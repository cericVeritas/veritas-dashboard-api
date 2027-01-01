const { createHmac } = require('node:crypto');
const { DynamoDBClient, GetItemCommand } = require('@aws-sdk/client-dynamodb');
const { LambdaClient, InvokeCommand } = require('@aws-sdk/client-lambda');
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { createSubmissionsHandler } = require('../services/claimsSubmissions.cjs');
const { createPriceLookup, parseProcedureCodes } = require('./priceLookup.cjs');
const { createOpenSearchRequest } = require('./openSearch.cjs');
const { createPriceMap, isStateId } = require('./priceMap.cjs');
const { analyticsFilters } = require('./claimAnalytics.cjs');
const { dynamoContracts } = require('./dynamoContracts.cjs');
const { InvalidContract } = require('./contractRegistry.cjs');
const { claimsIntake } = require('./claimsIntake.cjs');
const { claimsStorage } = require('./claimsStorage.cjs');
const { legacyFlatFileUpload } = require('./legacyFlatFileUpload.cjs');
const { createExpressSessions, verifySessionLogin } = require('./expressSessions.cjs');
const { CLIENT_ID, organizationClientMap, syntheticSessionUser } = require('./membership.cjs');
const { FEATURE_ROLES, featureAccess } = require('../services/featureRoles.cjs');
const { createPublicSignupApi, isPublicSignup, signupUnavailable } = require('./publicSignupApi.cjs');

const invocation = new LambdaClient();
const directory = new DynamoDBClient();
const manager = new SecretsManagerClient();
const pilotResolverArn = process.env.PILOT_MONGO_RESOLVER_ARN;
const pilotWriterArn = process.env.PILOT_MONGO_WRITER_ARN;
const pilotProvisionerArn = process.env.PILOT_MONGO_PROVISIONER_ARN;
const stageResolverArn = process.env.STAGING_MONGO_RESOLVER_ARN;
const productionAccounts = process.env.FIDUCIA360_MEMBERSHIP_SOURCE === 'production-accounts';
const productionResolverArn = process.env.PRODUCTION_ACCOUNT_RESOLVER_ARN;
if (productionAccounts && (
  process.env.FIDUCIA360_SESSION_ENVIRONMENT !== 'production' ||
  !/^arn:aws:lambda:us-east-1:788082721267:function:fiducia360-prod-pilot-membership-resolver:[1-9][0-9]*$/.test(productionResolverArn ?? '') ||
  stageResolverArn || pilotResolverArn || process.env.SESSION_DIRECTORY_TABLE ||
  process.env.FIXTURE_CLIENT_A || process.env.FIXTURE_CLIENT_B ||
  !process.env.ACCOUNT_WORKSPACE_TABLE || !process.env.WORKSPACE_DOCUMENTS_BUCKET ||
  process.env.WORKSPACE_DOCUMENTS_BUCKET === process.env.CLAIMS_BUCKET ||
  Boolean(process.env.CONTRACT_TABLE) !== Boolean(process.env.CONTRACT_HISTORY_TABLE)
)) throw new Error('Invalid production account workspace configuration.');
const productionClients = productionAccounts
  ? require('./productionAccountMembership.cjs').productionClientMap(process.env.PRODUCTION_ACCOUNT_CLIENTS)
  : new Map();
const productionEnrollment = productionAccounts
  ? require('./productionAccountMembership.cjs').productionEnrollment(process.env, productionClients)
  : null;
const productionWriterArn = process.env.PRODUCTION_ACCOUNT_MEMBERSHIP_WRITER_ARN;
const productionProvisionerArn = process.env.PRODUCTION_ACCOUNT_PROVISIONER_ARN;
if (productionWriterArn && (!productionAccounts ||
    !/^arn:aws:lambda:us-east-1:788082721267:function:fiducia360-prod-pilot-membership-writer:[1-9][0-9]*$/.test(productionWriterArn))) {
  throw new Error('Account invitations require the qualified production membership writer.');
}
if (productionProvisionerArn && (!productionEnrollment?.staffId ||
    !/^arn:aws:lambda:us-east-1:788082721267:function:fiducia360-prod-pilot-account-provisioner:[1-9][0-9]*$/.test(productionProvisionerArn))) {
  throw new Error('Customer provisioning requires the qualified production provisioner and approved staff and slots.');
}
if (productionEnrollment?.staffId && (!productionProvisionerArn || !productionWriterArn)) {
  throw new Error('Customer provisioning requires the production provisioner and membership writer.');
}
if (pilotWriterArn && (!pilotResolverArn ||
    !/^arn:aws:lambda:us-east-1:[0-9]{12}:function:fiducia360-pre-release-account-membership-writer$/.test(pilotWriterArn))) {
  throw new Error('The pilot membership writer requires the isolated account resolver.');
}
if (pilotResolverArn && (stageResolverArn || process.env.FIDUCIA360_SESSION_ENVIRONMENT !== 'pre-release' ||
    process.env.FIDUCIA360_MEMBERSHIP_SOURCE !== 'synthetic' || process.env.CLAIMS_INTAKE_DISABLED !== 'true')) {
  throw new Error('The pilot membership resolver requires the isolated account workspace.');
}
const pilotScope = pilotResolverArn ? require('./pilotMongoMembership.cjs') : null;
const pilotSlots = pilotScope?.pilotProvisioningSlots(process.env.PILOT_MONGO_PROVISIONING_SLOTS) ?? new Map();
const pilotStaff = pilotScope?.pilotProvisioningStaff(process.env.PILOT_MONGO_STAFF_ID, pilotSlots);
if (Boolean(pilotSlots.size) !== Boolean(pilotProvisionerArn) || (pilotProvisionerArn && (!pilotWriterArn ||
    !/^arn:aws:lambda:us-east-1:[0-9]{12}:function:fiducia360-pre-release-account-membership-provisioner$/.test(pilotProvisionerArn)))) {
  throw new Error('The staff provisioner requires the isolated pilot resolver and writer.');
}
const pilotClients = pilotScope?.pilotDirectoryClients(process.env.PILOT_MONGO_ACCOUNT_CLIENTS, pilotSlots) ?? new Map();
const mongoResolverArn = pilotResolverArn || stageResolverArn;
async function invokeMembership(arn, payload) {
  const response = await invocation.send(new InvokeCommand({
    FunctionName: arn, Payload: Buffer.from(JSON.stringify(payload)),
  }), { abortSignal: AbortSignal.timeout(14000) });
  if (response.FunctionError || !response.Payload) throw new Error('Account membership function unavailable.');
  return JSON.parse(Buffer.from(response.Payload).toString('utf8'));
}

const signupWriterArn = process.env.PUBLIC_SIGNUP_WRITER_ARN;
function configuredPublicSignup() {
  if (!signupWriterArn) return null;
  if (!productionAccounts ||
      !/^arn:aws:lambda:us-east-1:788082721267:function:fiducia360-prod-pilot-membership-writer:[1-9][0-9]*$/.test(signupWriterArn)) {
    throw new Error('Public signup requires the qualified production membership writer.');
  }
  const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
  const mail = new SESv2Client({ maxAttempts: 1 });
  return createPublicSignupApi({
    invoke: payload => invokeMembership(signupWriterArn, payload),
    send: message => mail.send(new SendEmailCommand(message), { abortSignal: AbortSignal.timeout(5000) }),
    from: process.env.PUBLIC_SIGNUP_EMAIL_FROM,
    portalOrigin: process.env.PUBLIC_SIGNUP_PORTAL_ORIGIN,
  });
}
const publicSignup = configuredPublicSignup();

const managedMembership = productionAccounts ? {
  owns: require('./productionAccountMembership.cjs').acceptsProductionIdentity,
  ownsAccount: accountId => productionClients.has(accountId),
  request: payload => invokeMembership(productionResolverArn, payload),
  ...(productionWriterArn ? { write: payload => invokeMembership(productionWriterArn, payload) } : {}),
  ...(productionProvisionerArn ? {
    canProvision: id => id === productionEnrollment.staffId,
    provision: payload => invokeMembership(productionProvisionerArn, payload),
  } : {}),
  async listMembers(accountId) {
    if (!productionClients.has(accountId)) return [];
    return (await this.request({ action: 'team', accountId })).records;
  },
} : mongoResolverArn ? {
  owns: pilotScope?.pilotDirectoryIdentity(pilotSlots) ?? require('./mongoAccountMembership.cjs').isMongoFixture,
  ownsAccount: accountId => pilotClients.has(accountId),
  request: payload => invokeMembership(mongoResolverArn, payload),
  ...(pilotWriterArn ? { write: payload => invokeMembership(pilotWriterArn, payload) } : {}),
  ...(pilotProvisionerArn ? {
    canProvision: id => id === pilotStaff,
    provision: payload => invokeMembership(pilotProvisionerArn, payload),
  } : {}),
  async listMembers(accountId) {
    if (pilotScope && !this.ownsAccount(accountId)) return [];
    return (await this.request({ action: 'team', accountId })).records;
  },
} : null;
const storage = claimsStorage(process.env.CLAIMS_BUCKET, process.env.TRANSACTION_TABLE);
const workspaceDocuments = productionAccounts ? claimsStorage(process.env.WORKSPACE_DOCUMENTS_BUCKET) : storage;
const workspaceAssets = productionAccounts ? {
  ...storage,
  stage: workspaceDocuments.stage,
  download: workspaceDocuments.download,
} : storage;
const fixtureClients = [process.env.FIXTURE_CLIENT_A, process.env.FIXTURE_CLIENT_B].filter(Boolean);
const syntheticUploadBucket = process.env.SYNTHETIC_UPLOAD_BUCKET;
if (syntheticUploadBucket && (process.env.FIDUCIA360_SESSION_ENVIRONMENT !== 'pre-release'
    || process.env.FIDUCIA360_MEMBERSHIP_SOURCE !== 'synthetic'
    || process.env.CLAIMS_INTAKE_DISABLED !== 'true'
    || fixtureClients.join(',') !== 'fiducia-prerelease-a,fiducia-prerelease-b'
    || syntheticUploadBucket === process.env.CLAIMS_BUCKET)) {
  throw new Error('Synthetic uploads require isolated pre-release fixture clients and storage.');
}
const syntheticUploadClients = new Set(syntheticUploadBucket ? fixtureClients : []);
const syntheticStorage = syntheticUploadBucket ? claimsStorage(syntheticUploadBucket, process.env.TRANSACTION_TABLE) : null;
const syntheticIntake = syntheticStorage ? claimsIntake(syntheticStorage) : null;
const syntheticFlatFiles = syntheticStorage ? legacyFlatFileUpload(syntheticStorage) : null;
const onboardingStaff = new Set();
const onboardingClients = new Set();
if (process.env.FIDUCIA360_SESSION_ENVIRONMENT === 'pre-release' &&
    process.env.FIDUCIA360_MEMBERSHIP_SOURCE === 'synthetic' && process.env.ACCOUNT_WORKSPACE_TABLE &&
    process.env.CLAIMS_INTAKE_DISABLED === 'true' && process.env.CUSTOMER_ONBOARDING_STAFF_IDS &&
    process.env.CUSTOMER_ONBOARDING_CLIENT_IDS) {
  for (const id of process.env.CUSTOMER_ONBOARDING_STAFF_IDS.split(',')) {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('Invalid onboarding staff identity.');
    onboardingStaff.add(id);
  }
  for (const id of process.env.CUSTOMER_ONBOARDING_CLIENT_IDS.split(',')) {
    if (!CLIENT_ID.test(id) || fixtureClients.includes(id) || onboardingClients.has(id)) {
      throw new Error('Invalid or overlapping onboarding claims client.');
    }
    onboardingClients.add(id);
  }
}
const canOnboard = id => onboardingStaff.has(id) || managedMembership?.canProvision?.(id) === true;
const workspace = process.env.FIDUCIA360_MEMBERSHIP_SOURCE !== 'mongodb' && process.env.ACCOUNT_WORKSPACE_TABLE
  ? require('./accountWorkspace.cjs').createAccountWorkspace({ directory,
    directoryTable: process.env.SESSION_DIRECTORY_TABLE, workspaceTable: process.env.ACCOUNT_WORKSPACE_TABLE,
    sendInvitation: configuredInvitationSender(),
    assets: workspaceAssets, managedMembership, onboardingClients, canOnboard }) : null;
function configuredInvitationSender() {
  const from = productionAccounts ? process.env.PUBLIC_SIGNUP_EMAIL_FROM : process.env.INVITATION_MAIL_FROM;
  if (!from) return undefined;
  const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
  const { createAnalystInvitationEmail } = require('./analystInvitationEmail.cjs');
  const mail = new SESv2Client({ maxAttempts: 1 });
  const secretArn = process.env.INVITATION_MAIL_SECRET_ARN;
  const send = message => mail.send(new SendEmailCommand(message), { abortSignal: AbortSignal.timeout(5000) });
  return createAnalystInvitationEmail({
    from,
    portalOrigin: productionAccounts ? process.env.PUBLIC_SIGNUP_PORTAL_ORIGIN : process.env.INVITATION_PORTAL_ORIGIN,
    staging: !productionAccounts,
    send: secretArn ? async message => {
      const { readInvitationMailSecret } = require('../services/invitationMailSecret.cjs');
      const config = await readInvitationMailSecret(async () => {
        const secret = await manager.send(new GetSecretValueCommand({ SecretId: secretArn }),
          { abortSignal: AbortSignal.timeout(4000) });
        return secret.SecretString;
      });
      if (config.transport !== 'ses' || config.from !== message.FromEmailAddress) {
        throw new Error('Invitation mail configuration is unavailable.');
      }
      return send({ ...message, FromEmailAddress: config.from });
    } : send,
  });
}
const intake = claimsIntake(storage);
const claimIntakeEnabled = productionAccounts || process.env.CLAIMS_INTAKE_DISABLED !== 'true';
const contractTable = process.env.CONTRACT_TABLE;
const contractHistoryTable = process.env.CONTRACT_HISTORY_TABLE;
const contractRoleBindings = process.env.CONTRACT_PORTAL_ROLES;
if ((contractRoleBindings && !(contractTable && contractHistoryTable)) ||
    (productionAccounts && contractTable && !contractRoleBindings)) {
  throw new Error('Invalid Contract Portal role configuration.');
}
const contracts = contractTable && contractHistoryTable && !contractRoleBindings
  ? dynamoContracts(contractTable, contractHistoryTable) : null;
const scopedContracts = contractRoleBindings
  ? require('./scopedContracts.cjs').createScopedContracts(contractTable, contractHistoryTable, contractRoleBindings)
  : null;
const openSearch = process.env.PRICING_SEARCH_URL && process.env.PRICING_SEARCH_SECRET
  ? createOpenSearchRequest({
      endpoint: process.env.PRICING_SEARCH_URL,
      getCredentials: async () => {
        const response = await manager.send(
          new GetSecretValueCommand({ SecretId: process.env.PRICING_SEARCH_SECRET }),
          { abortSignal: AbortSignal.timeout(4000) },
        );
        const { username, password } = JSON.parse(response.SecretString);
        if (!username || !password) throw new Error('Invalid staging pricing credential');
        return { username, password };
      },
    })
  : null;
const pricingSearch = openSearch && createPriceLookup(openSearch);
const priceMap = openSearch && createPriceMap(openSearch);
let signingKey;
function getSigningKey() {
  signingKey ??= manager.send(new GetSecretValueCommand({ SecretId: process.env.SESSION_SIGNING_SECRET }),
    { abortSignal: AbortSignal.timeout(4000) }).then(result => {
    const { key } = JSON.parse(result.SecretString);
    if (typeof key !== 'string' || key.length < 32) throw new Error('Invalid staging signing key');
    return key;
  }).catch(error => {
    signingKey = undefined;
    throw error;
  });
  return signingKey;
}

function createSessions() {
  const source = process.env.FIDUCIA360_MEMBERSHIP_SOURCE ?? 'synthetic';
  if (productionAccounts) {
    return createExpressSessions({
      getSigningKey,
      allowedClients: new Set(productionClients.values()),
      enableAccounts: true,
      claimIntakeEnabled,
      canOnboard,
      session: { issuer: 'fiducia360-production', audience: 'fiducia360-production-api' },
      async getUser(identifier, subjectId) {
        return (await managedMembership.request({ action: 'lookup', identifier, subjectId })).record;
      },
      async getLoginUser(identifier, password) {
        return (await managedMembership.request({ action: 'login', identifier, password })).record;
      },
    });
  }
  if (source === 'mongodb') {
    const secret = process.env.MEMBERSHIP_MONGO_SECRET;
    if (!secret || process.env.SESSION_DIRECTORY_TABLE || process.env.FIXTURE_CLIENT_A || process.env.FIXTURE_CLIENT_B) {
      throw new Error('Invalid MongoDB portal membership configuration.');
    }
    const organizationClients = organizationClientMap(process.env.CLAIMS_ENGINE_ORGANIZATION_CLIENTS);
    const { mongoMembershipDirectory } = require('./mongoMembership.cjs');
    const getUser = mongoMembershipDirectory({
      organizationClients,
      async loadConnection() {
        const response = await manager.send(new GetSecretValueCommand({ SecretId: secret }),
          { abortSignal: AbortSignal.timeout(4000) });
        return JSON.parse(response.SecretString);
      },
    });
    const realm = process.env.FIDUCIA360_SESSION_ENVIRONMENT === 'pre-release' ? 'pre-release' : 'production';
    return createExpressSessions({
      getUser, getSigningKey, allowedClients: new Set(organizationClients.values()),
      session: { issuer: 'fiducia360-' + realm, audience: 'fiducia360-' + realm + '-api' },
    });
  }
  if (source !== 'synthetic' || !process.env.SESSION_DIRECTORY_TABLE) {
    throw new Error('Invalid synthetic portal membership configuration.');
  }
  const reserved = [...pilotSlots.values()].map(slot => slot.clientId);
  if (reserved.some(client => onboardingClients.has(client) || fixtureClients.includes(client))) {
    throw new Error('Staff provisioning clients must be separate from other pre-release claims partitions.');
  }
  const mapped = new Set([...onboardingClients, ...reserved]);
  const allowedClients = new Set([...fixtureClients, ...mapped]);
  if ([...pilotClients.values()].some(client => !mapped.has(client))) {
    throw new Error('Pilot account grants must use the reserved pre-release claims partitions.');
  }
  async function fixtureUser(email) {
    const response = await directory.send(new GetItemCommand({
      TableName: process.env.SESSION_DIRECTORY_TABLE, Key: { email: { S: email } }, ConsistentRead: true,
    }), { abortSignal: AbortSignal.timeout(4000) });
    const record = response.Item ? syntheticSessionUser(JSON.parse(response.Item.record.S), allowedClients) : null;
    if (!record || !pilotScope) return record;
    return { ...record, memberships: record.memberships.filter(member => !pilotClients.has(member.organizationId)) };
  }
  return createExpressSessions({
    getSigningKey, allowedClients, enableAccounts: Boolean(workspace), claimIntakeEnabled, syntheticUploadClients, canOnboard,
    ...(process.env.FIDUCIA360_SESSION_ENVIRONMENT === 'pre-release' ? {
      session: { issuer: 'fiducia360-pre-release', audience: 'fiducia360-pre-release-api' },
    } : {}),
    async getUser(identifier, subjectId) {
      if (!managedMembership?.owns(identifier)) return fixtureUser(identifier);
      return (await managedMembership.request({ action: 'lookup', identifier, subjectId })).record;
    },
    ...(managedMembership ? {
      async getLoginUser(identifier, password) {
        if (!managedMembership.owns(identifier)) return verifySessionLogin(await fixtureUser(identifier), password);
        return (await managedMembership.request({ action: 'login', identifier, password })).record;
      },
    } : {}),
  });
}

const sessions = createSessions();

async function invokeList(params) {
  const response = await invocation.send(new InvokeCommand({
    FunctionName: process.env.SUBMISSION_LIST_ARN, Payload: Buffer.from(JSON.stringify(params)),
  }), { abortSignal: AbortSignal.timeout(15000) });
  if (response.FunctionError || !response.Payload) throw new Error('Submission lookup failed');
  return JSON.parse(Buffer.from(response.Payload).toString('utf8'));
}

exports.handler = async (event, context) => {
  const headers = { 'content-type': 'application/json', 'cache-control': 'private, no-store' };
  const send = (statusCode, value) => ({ statusCode, headers, body: JSON.stringify(value) });
  const method = event.requestContext?.http?.method;
  const path = event.rawPath;
  // API Gateway supplies the configured CORS headers. Preflight requests
  // are sent before the browser includes the authentication token.
  if (method === 'OPTIONS') return { statusCode: 204, headers, body: '' };
  try {
    if (method === 'POST' && isPublicSignup(path)) {
      const response = publicSignup ? await publicSignup(event) : signupUnavailable;
      return send(response.statusCode, response.body);
    }
    if (workspace && method === 'POST' && path === '/api/account-invitations/accept') {
      const accepted = await workspace.handle(event);
      return send(accepted.statusCode, accepted.body);
    }
    if (method === 'POST' && (path === '/api/login' || path === '/api/verifyToken' ||
        (workspace && path === '/api/session/account'))) {
      return await sessions.handle(event, context);
    }
    const subject = await sessions.authenticate(event.headers?.authorization);
    if (!subject) return send(401, { error: 'Sign in to continue.' });
    const hasFeature = (...roles) => featureAccess(subject.user.roles, ...roles);
    const forbidden = () => send(403, { error: 'Your roles or organization membership do not allow this action.' });

    if (path === '/api/file/upload' && method === 'POST' && syntheticFlatFiles) {
      if (!syntheticUploadClients.has(subject.clientId) || !subject.user.permissions.submitClaims) return forbidden();
      const { statusCode, body } = await syntheticFlatFiles(subject.clientId, event);
      return send(statusCode, body);
    }
    if (path === '/api/account/all' && method === 'GET') return send(200, subject.user.accounts ?? []);
    if (workspace && (path === '/api/customer-onboarding' || path?.startsWith('/api/accounts/'))) {
      const response = await workspace.handle(event, subject);
      if (response) return send(response.statusCode, response.body);
    }
    const contractPath = /^\/api\/contracts\/([^/]+)(?:\/(deactivate|history))?$/.exec(path);
    const listsContracts = path === '/api/contracts' && method === 'GET';
    const createsContract = path === '/api/contracts' && method === 'POST';
    const readsContract = contractPath && !contractPath[2] && method === 'GET';
    const editsContract = contractPath && !contractPath[2] && method === 'PUT';
    const deactivatesContract = contractPath?.[2] === 'deactivate' && method === 'POST';
    const readsContractHistory = contractPath?.[2] === 'history' && method === 'GET';
    if (listsContracts || createsContract || readsContract || editsContract || deactivatesContract || readsContractHistory) {
      if (!subject.clientId || !hasFeature(FEATURE_ROLES.contractPortal)) return forbidden();
      const writesContract = createsContract || editsContract || deactivatesContract;
      if (writesContract && !subject.user.permissions.manageContracts) {
        return send(403, { error: 'Your organization membership does not allow contract changes.' });
      }
      const registry = scopedContracts ? scopedContracts(subject.clientId, writesContract ? 'write' : 'read') : contracts;
      if (!registry) return send(503, { error: 'Contract Portal is unavailable.' });
      if (listsContracts) {
        return send(200, { records: await registry.search(subject.clientId, event.queryStringParameters ?? {}) });
      }
      if (readsContract || readsContractHistory) {
        const { statusCode, body } = readsContractHistory
          ? await registry.history(subject.clientId, contractPath[1])
          : await registry.detail(subject.clientId, contractPath[1]);
        return send(statusCode, body);
      }
      if (typeof event.body !== 'string' || event.body.length > 4096) {
        return send(400, { error: 'Invalid contract details.' });
      }
      let input;
      try {
        input = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body);
      } catch { return send(400, { error: 'Invalid contract details.' }); }
      const actor = { id: subject.id, name: subject.user.username };
      let result;
      if (createsContract) result = await registry.create(subject.clientId, input, actor);
      else if (editsContract) result = await registry.edit(subject.clientId, contractPath[1], input, actor);
      else result = await registry.deactivate(subject.clientId, contractPath[1], input, actor);
      const { statusCode, body } = result;
      return send(statusCode, body);
    }
    const dashboardTotals = path === '/api/claims-engine/dashboard/totals';
    if ((dashboardTotals || path === '/api/claims-engine/analytics') && method === 'GET') {
      if (!subject.clientId || !hasFeature(dashboardTotals ? FEATURE_ROLES.dashboard : FEATURE_ROLES.analytics)) {
        return forbidden();
      }
      const query = event.queryStringParameters ?? {};
      const filters = analyticsFilters(dashboardTotals
        ? { start: query.start, end: query.end, codeType: 'ALL' } : query);
      if (!filters) return send(400, { error: 'Select a valid date range of up to 90 days.' });
      if (!process.env.CLAIMS_ANALYTICS_ARN) return send(503, { error: 'Analytics is unavailable.' });
      const memberKey = createHmac('sha256', await getSigningKey()).update('analytics:' + subject.clientId).digest('hex');
      const response = await invocation.send(new InvokeCommand({
        FunctionName: process.env.CLAIMS_ANALYTICS_ARN,
        Payload: Buffer.from(JSON.stringify({ clientId: subject.clientId, filters, memberKey })),
      }), { abortSignal: AbortSignal.timeout(18000) });
      if (response.FunctionError || !response.Payload) throw new Error('Analytics invocation failed');
      const result = JSON.parse(Buffer.from(response.Payload).toString('utf8'));
      if (result.error === 'ANALYTICS_RANGE_TOO_LARGE') {
        return send(422, { error: 'Too many claims for this view. Choose a shorter date range.' });
      }
      if (result.clientId !== subject.clientId) throw new Error('Unexpected analytics response');
      return send(200, dashboardTotals ? { totals: result.totals }
        : { totals: result.totals, options: result.options, rankings: result.rankings });
    }
    if (path === '/api/pricing/lookup' && method === 'GET') {
      if (hasFeature(FEATURE_ROLES.contractPortal) &&
          !Object.values(FEATURE_ROLES).some(role => role !== FEATURE_ROLES.contractPortal && hasFeature(role))) {
        return forbidden();
      }
      const codes = parseProcedureCodes(event.queryStringParameters?.codes);
      if (!codes) return send(400, { error: 'Enter up to 20 valid five-character CPT or HCPCS codes.' });
      if (!pricingSearch) return send(503, { error: 'Pricing lookup is unavailable.' });
      return send(200, await pricingSearch(codes));
    }
    if (path === '/api/pricing/map' && method === 'GET') {
      if (!hasFeature(FEATURE_ROLES.mapView)) return forbidden();
      const { code, state } = event.queryStringParameters ?? {};
      const codes = parseProcedureCodes(code);
      if (!codes || codes.length !== 1 || (state !== undefined && !isStateId(state))) {
        return send(400, { error: 'Enter one valid CPT or HCPCS code and an optional state.' });
      }
      if (!priceMap) return send(503, { error: 'Geographic pricing is unavailable.' });
      return send(200, await priceMap(codes[0], state));
    }
    const match = /^\/api\/claims-engine\/organizations\/([a-f0-9]{24})\/submissions(?:\/([a-f0-9]{64})(?:\/artifacts\/([a-z0-9]+))?)?$/.exec(path);
    if (match && match[1] !== subject.organizationId) {
      return send(403, { error: 'Claims submissions are unavailable for this organization.' });
    }
    if (method === 'GET' && match && !match[2]) {
      if (!hasFeature(FEATURE_ROLES.dashboard, FEATURE_ROLES.auditAndReprice)) return forbidden();
      const response = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        set(key, value) { headers[key.toLowerCase()] = value; },
        json(value) { return send(this.statusCode, value); },
      };
      if (productionAccounts && !process.env.SUBMISSION_LIST_ARN) return send(503, { error: 'Claims submissions are unavailable.' });
      const list = createSubmissionsHandler({
        organizationClients: new Map([[subject.organizationId, subject.clientId]]),
        findMembership: async (id, org) => id === subject.id && org === subject.organizationId,
        invokeList,
      });
      return list({ params: { organizationId: match[1] }, query: event.queryStringParameters ?? {},
        user: subject.user }, response);
    }
    if (match) {
      if (!hasFeature(FEATURE_ROLES.auditAndReprice)) return forbidden();
      const syntheticUpload = method === 'POST' && syntheticUploadClients.has(subject.clientId);
      if (method === 'POST' && !subject.user.permissions.submitClaims) {
        return send(403, { error: 'Your organization membership does not allow claim submissions.' });
      }
      if (productionAccounts && (!process.env.CLAIMS_BUCKET || !process.env.TRANSACTION_TABLE)) {
        return send(503, { error: 'Claims submissions are unavailable.' });
      }
      const handleIntake = syntheticUpload ? syntheticIntake : intake;
      const { statusCode, body } = await handleIntake(subject, match[1], method, match[2], match[3], event);
      return send(statusCode, body);
    }
    return send(404, { error: 'Endpoint unavailable in the staging preview.' });
  } catch (error) {
    if (error instanceof InvalidContract) return send(400, { error: error.message });
    console.error('Fiducia360 staging request failed');
    return send(502, { error: 'The staging service could not complete this request.' });
  }
};
