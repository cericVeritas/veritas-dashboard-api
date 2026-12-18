# Fiducia360 staging preview middleware

The frontend workflow deploys the `fiducia360-redesign` branch to Amplify
`staging` with `REACT_APP_CLAIMS_ENGINE_ENABLED=true` and
`REACT_APP_VERITAS_API_URL` set to this stack's `ApiEndpoint`. The staging
middleware reuses the organization-scoped submission route and invokes the
private listing Lambda identified by `ListingArn`.

The staging Express sign-in uses the DynamoDB directory named in
`SessionDirectoryName`. The `TestIdentityASecret`, `TestIdentityBSecret`, and
`TestIdentityReaderSecret` outputs identify the synthetic sign-in credentials in
AWS Secrets Manager. A and B are operators for their own organizations. The reader
belongs to A and can view A's claims, files, rates, and contract history. The
middleware checks the active membership on each authenticated request and signs
sessions that expire after 45 minutes.

Run `npm ci --omit=dev --prefix staging`. Package the top-level `.cjs` files in
`staging/`, `staging/node_modules/`, `services/claimsSubmissions.cjs`,
`services/verifyPassword.cjs`, and `services/featureRoles.cjs` at those relative
paths in the Lambda ZIP.
The Lambda Node.js runtime provides the AWS SDK. Deploy
`fiducia360-preview.yaml` with an immutable CodeKey, the
`SubmissionListFunctionArn` output from the staging transaction stack, and
the staging claims engine's OpenSearch URL and read-only secret ARN.

Authenticated Price Lookup requests accept up to 20 CPT/HCPCS codes. The
staging endpoint returns median facility and non-facility rates from the CMS
physician fee schedule. CMS OPPS supplies a facility rate when the physician
schedule has none. Clinical lab, equipment, and drug schedules can supply a
reference rate when both site-specific rates are unavailable.

Map View uses the CMS geography feed to report national and state aggregates
by code and setting. It estimates totals by multiplying each per-service CMS
average by the published service count. A state drilldown can also show the
range of positive provider-level average allowed amounts from the CMS provider
feed. Those ranges use a different dataset from the geographic averages.

The private Analytics Lambda reads the staging transaction index and claims
bucket configured by `AnalyticsTransactionTable` and `AnalyticsClaimsBucket`.
It reports only repriced claims in completed submissions, using UTC intake
dates. Code-type filters count matching claims once and total matching service
lines. Flat-rate savings remain available in the all-codes view at claim level.
State and group come from billing-provider and primary subscriber loops in the
archive. Member rankings use an organization-scoped pseudonym.

Contract Portal uses the staging stack's DynamoDB contract registry. Search
and creation use the client tied to the signed session. Procedure, state, and
status filters match exact values. Description search matches case-insensitive
substrings. Only users with the operator role can create, edit, or deactivate
contracts in their organization. Updates check the record revision to avoid
overwriting a more recent change. Staging repricing takes an active-contract
snapshot at intake.
Contract history records the signed-in operator, UTC timestamp, and changed
fields in the same DynamoDB transaction as each saved change. The history
endpoint is scoped to the same organization as the contract. Identifier changes
are recorded without storing member IDs or provider TINs in history. Contracts
created before tracking began may have only later history entries.

Audit and Reprice accepts 837 uploads up to 4 MiB. Uploads go to the
versioned staging intake bucket and use the existing claims workflow.
The transaction index verifies ownership before the API reads submission
details or returns a two-minute attachment link to a published result.

## Production membership configuration

The redesigned middleware can authenticate against the existing Fiducia360
MongoDB `users` and `employerGroup` collections. Set
`FIDUCIA360_MEMBERSHIP_SOURCE=mongodb` and
`CLAIMS_ENGINE_ORGANIZATION_CLIENTS` on the middleware and analytics functions
for the production release. The latter is a JSON object that maps each approved
MongoDB `employerGroup` document `_id` to a distinct claims-engine client ID. The middleware
requires `MEMBERSHIP_MONGO_SECRET` to reference a Secrets Manager JSON secret
with `uri` and `database` fields. Use a MongoDB account with read access to
these collections over TLS and a separate production `SESSION_SIGNING_SECRET`.
Point the redesigned frontend at this middleware's API endpoint.

Authentication issues an application session with or without an organization.
Selecting an unavailable group leaves the session without an active group.
The middleware reads the user's current `roles` and organization membership
on each authenticated request. Losing membership removes organization access
while preserving the application session.

Issue `dashboard`, `audit-and-reprice`, `map-view`, `analytics`,
`contract-portal`, `data-feed`, or `settings` in `veritas.users.roles` for the
corresponding page. Existing `contract` grants Contract Portal access. A session
without an organization receives Contract Portal page access by default.
Reading organization contracts or history requires the page role and
membership in the active group's `_users` array. Managing rates or uploading
claims also requires `_admins` membership. Dashboard totals and full Analytics
rankings have their own API routes and permissions.

The staging stack uses its DynamoDB fixture directory with the same membership
and permission rules. Its Lambda role and environment use staging resources
and signing credentials. The production network path, secret access, and
approved organization mappings must be verified during the production-configured
pre-release check.

## Isolated pre-release

`fiducia360-pre-release.yaml` provisions an IAM-invoked verification environment
with dedicated buckets, transaction and contract tables, and a signing key.
The middleware, membership verifier, analytics, and submission listing
functions use immutable artifacts in this stack's deployment bucket. The
pre-release claims store is for synthetic fixtures. Claim intake and outbound
delivery are disabled. The separate `fiducia360-pre-release-web` stack serves
the React build and routes same-origin `/api/*` requests to the pre-release
middleware. Its HTTPS endpoint uses the synthetic pilot membership store.
[Hosted pre-release portal](https://iw7jvp5gk5.execute-api.us-east-1.amazonaws.com/contract) ·
[Hosting template](fiducia360-pre-release-web.yaml)

The `fiducia360-pre-release` stack in `us-east-1` completed its initial
deployment on December 17, 2026. Before pilot setup, health returned HTTP `200`,
sign-in returned HTTP `503`, and the verifier reported `PENDING_CONFIGURATION`.
The approved pilot is now active. See the [pilot evidence](#isolated-pre-release-pilot-evidence).

Deploy the stack with the artifact keys empty to provision its private
deployment bucket. Upload the tested middleware ZIP and submission listing
JAR at the digest-based keys accepted by the template, then update the stack
with both keys. Invoke the middleware with `GET /health` in an HTTP API v2
event and invoke the membership verifier with an empty object to check readiness.
Application sign-in returns HTTP `503` until both membership inputs are set.

`fiducia360-pilot-membership.yaml` provisions the dedicated pilot DocumentDB
cluster, its private network, and Secrets Manager entries for synthetic users.
An IAM-only invocation of `seedPilotMembership.cjs` creates the two approved
employer groups, their operator and reader accounts, and a database-scoped
read credential. Remove the bootstrap function and its temporary admin secret
grant after the reader credential has been verified.

For the isolated pilot, set `PilotMembershipSecretArn`, `PilotRuntimeSubnetId`,
and `PilotRuntimeSecurityGroupId` from the pilot stack outputs. Setting the
approved map with those parameters runs the middleware and membership verifier
in the dedicated pilot network using the same read-only credential.

Set `MembershipMongoSecretArn` to the approved read-only Secrets Manager
reference to allow the private verifier to check TLS and effective database
privileges. Setting `ApprovedOrganizationClientMap` then enables the
organization lookup and configures the middleware. Verify the reported
mapping count against the approved list before testing pilot sessions.
The verifier returns aggregate counts without changing membership or
reading claim records.

For Amazon DocumentDB, include the public AWS `global-bundle.pem` at the
middleware ZIP root when the secret's URI refers to that relative file.
The verifier needs an approved private path to DocumentDB and access to
Secrets Manager from that network. Percent-encode reserved characters in
the URI's username and password before saving the secret.

The optional `VerifierVpcId` and verifier subnet parameters attach the
membership verifier to a dedicated subnet in the database VPC. The stack
uses the existing database source-group rule and creates a local-only
route table, a separate network ACL, and a Secrets Manager interface
endpoint. It uses the endpoint's own hostname and leaves VPC-wide DNS
resolution alone. The endpoint policy permits the verifier role to fetch
the configured secret. A URI parse failure can still report whether the
TLS handshake reached the DocumentDB endpoint.

On December 17, 2026, the pre-release verifier retrieved its secret through
the dedicated VPC endpoint and completed a TLS handshake with DocumentDB
from the isolated subnet.

## Production readiness checklist

**The redesign release is on hold.** The production JWT hotfix and key rotation
were completed on December 14, 2026. On December 18, 2026 ET, hosted
pre-release sign-in, Contract Portal access, and tenant and rate permissions
passed with synthetic users. The production release blockers below remain open.

### Staging evidence

- [x] Removed JWT signing secrets, bearer tokens, passwords, and decoded user
  data from authentication logs on the API redesign branch. The 28 middleware
  tests passed, including three regressions that capture logs from Express
  authentication and authorization. [JWT logging fix and tests](https://github.com/cericVeritas/veritas-dashboard-api/commit/15bb2c4dc29f570ddd91b0199fbf385d4f4bf8ee)
- [x] Deployed staging Express sign-in backed by the synthetic organization
  directory. Four session tests passed, including a regression that rechecks a
  changed and then revoked membership on an existing session. Amplify staging
  job 21 served frontend revision `da95768` after all 24 frontend tests passed.
  A read-only follow-up confirmed that revision and HTTP 200 for all six
  redesigned staging routes.
  [Staging middleware](https://github.com/cericVeritas/veritas-dashboard-api/commit/52ec95c23177b6322df785026416703ebb913bdd) ·
  [Frontend deployment checks](https://github.com/cericVeritas/veritas-dashboard/actions/runs/48722563753)
- [x] Signed in as A, B, and the reader in staging Chrome on December 11, 2026.
  A and its reader each saw 42 repriced claims, 10 contracts, and only A's
  Analytics groups and submissions. B saw 3 repriced claims, 1 contract, and
  only B's groups and submissions. Claim totals use the default reporting window.
  Chrome showed the applicable 837, 999, and exception report controls for owned
  files. The live API returned an owned 837 for each identity and denied all six
  cross-organization artifact requests and all three cross-organization contract
  reads.
- [x] Verified that the reader could view A's rates and change history.
  Chrome hid Create, Edit, and Deactivate. The live API returned `403` for
  all three actions, and the tested rate, revision, and history matched their
  before values.
- [x] Deployed the staging session logging changes from API revision
  `a6a6267` on December 16, 2026. Verified the deployed ZIP SHA-256
  `f42321a631beda53525b5cf363df16c33a3e4a927578b649160ac7bb42c272eb`. A synthetic
  operator signed in, verified the same principal, and made a protected
  read with HTTP `200` on each request. A wrong password returned HTTP
  `401`. Four invocation log tails contained zero sensitive-data matches.
  The public login endpoint returned HTTP `400` for an empty request and
  HTTP `204` for the login preflight from the staging app origin.
- [x] Verified the shared membership rules on the deployed staging ZIP with
  SHA-256 `313eef376b89a2b705f6d5c5838e2a823b3da987ad2ad941b14a1882a8281ab6`. Both synthetic
  operators and the reader signed in. Each operator could list its own
  organization's submissions and contracts. The reader could list A's
  submissions and contracts. Both cross-organization claim lists returned
  `403`. Both cross-organization submission details, all seven cross-organization
  artifact requests, and all four cross-organization contract and history
  requests returned `404`. Five owned artifacts had download links. The
  reader's create, edit, and deactivate requests returned `403`, and the
  contract's rate, revision, and history matched the before values. All 30
  backend tests and seven middleware tests passed.

### Isolated pre-release pilot evidence

The mappings below were approved and applied in `fiducia360-pre-release` on
December 17, 2026 ET. The database is `fiducia360_pilot` in a dedicated
DocumentDB cluster and VPC. The pilot uses synthetic users and claim records.

| Employer group | `employerGroup._id` | Claims-engine `clientId` |
| --- | --- | --- |
| Veritas | `68acc0fa9316414331798dcc` | `f360-mxevyqmc-a` |
| Adroit Solutions LLC | `68acc0269316414331798dc6` | `f360-mxevyqmc-b` |

- [x] The verifier matched both approved groups over verified TLS and confirmed
  effective read-only privileges on `users` and `employerGroup`. The temporary
  bootstrap function and its admin secret grant were removed.
- [x] In the original IAM-invoked pilot, one synthetic operator and one
  synthetic reader in each group signed in and saw their own submission.
  Cross-group sign-ins and routes returned `403` on that build. Requests for a
  foreign submission or artifact ID through the caller's own group route
  returned `404`.
- [x] All four users could access their own 837, 999, and exception report
  links. Both operators downloaded all three artifacts. The six files matched
  their expected SHA-256 digests.
- [x] Operators and readers could see their own contracts. Foreign contract and
  history requests returned `404`. Both operators changed their own rates and
  received `404` when attempting a cross-group edit. Both readers received
  `403` when editing their own contract, and each denied request preserved the
  rate and revision.
- [x] All 14 middleware tests passed. The live API and membership stacks were
  healthy, with the middleware artifact SHA-256
  `40fb83c8a8564eaeaf836a85881c8a0537d5b5a09c97432a480c6b9cf7e8ada3`.
- [x] Verified membership checks in legacy Express before binding a session to
  a group. Live pre-release API tests of the revised policy confirmed that
  selecting the other pilot organization issues a valid session with no active
  organization. That session received `403` for organization-scoped claims,
  contracts, and dashboard totals.

### Hosted pre-release sign-in and Contract Portal

Verified December 18, 2026 ET in desktop Chrome and through the same hosted
HTTPS API. The pilot used the two approved synthetic organizations above and
an unaffiliated synthetic user. [Hosted Contract Portal](https://iw7jvp5gk5.execute-api.us-east-1.amazonaws.com/contract)

| Account | Chrome Contract Portal result |
| --- | --- |
| No organization | Signed in and opened Contract Portal from the menu and the direct link. The page showed the organization membership notice with no contract rows or rate controls. |
| Organization A operator | Saw A's one synthetic contract, with edit controls available. |
| Organization B operator | Saw B's one synthetic contract, with edit controls available. |
| Organization A read-only | Saw A's one synthetic contract and its History control. Create, Edit, and Deactivate were hidden. |

- [x] Unauthenticated contract requests returned `401`. The unaffiliated
  session received the default Contract Portal page grant and retained it on
  session verification. Contract list, detail, history, create, edit, and
  deactivate requests returned `403` for that session.
- [x] The two operators and the reader each received exactly their own
  organization's contract records. Own contract and history requests returned
  `200`. Cross-organization contract and history requests returned `404` for
  all three accounts.
- [x] The hosted API rejected the read-only rate edit with `403` and the
  organization membership permission error. The contract's rate, revision,
  and audit history matched their before values.
- [x] The role and default access changes passed 54 API and 26 frontend
  regression tests. Eight additional checks passed against the hosted
  frontend package for route fallback, assets, and request handling.

| Tested artifact | SHA-256 |
| --- | --- |
| Pre-release middleware ZIP | `1411fa0bd579bb5ff0db35734247d9fd58fcb858f49360c5f9917533c60cffa0` |
| React build ZIP | `41c9d8ed69514e87c9b69c2836ab30384c02da7077cc95852d2b88cf9336d921` |
| Hosted frontend Lambda ZIP | `46a89f6b4d0402ff5f3c5899704ee9068cb63071c6702c1374aa95d8b194e118` |

### Production JWT hotfix

- [x] Verified the previous production API at `92c4191`. Its retained service
  journal contained 17 entries with the same signing key between October 22
  and November 17, 2026 UTC.
- [x] Deployed approved hotfix `56cb40fcc9c0425a1bd9652a4a0e3cc29b5ce5c7`.
  The build removes sensitive auth diagnostics and the MongoDB connection URL
  from startup logs. All five regression tests passed on production's Node.js
  version, 23.11.1.
- [x] Rotated the production signing key and activated it as the only key.
  The pre-cutover synthetic JWT returned `success: false` and `user: null`
  from `/api/verifyToken` and received HTTP `401` on a protected read,
  confirming rejection of previous-key sessions. Calvin's fresh sign-in
  opened the production Contract Portal.
- [x] Reviewed 265 journal entries from the final service invocation after
  the fresh sign-in. The scan found zero matches for the signing key, JWTs,
  known decoded-user log markers, or database connection credential
  diagnostics. During verification the API restarted and recovered with the
  same patched build and replacement key.
- [x] Restored normal `/api/*` forwarding and removed the temporary
  maintenance rule. The load balancer target was healthy, the production
  app returned HTTP `200`, and the login preflight returned HTTP `204`
  for the production app origin. The credential-free token check returned
  the expected HTTP `400`.
- [x] Verified both logging fixes in API redesign revision `a6a6267` and
  in the production API rollback baseline `56cb40f`. The redesign passed
  30 API tests and five staging session tests. The checksummed `56cb40f`
  rollback bundle passed all five auth and database redaction regressions
  on Node.js 23.11.1.

### Release blockers

- [ ] **Production identity, mappings, and API routing.** The private verifier
  confirmed TLS and read-only access to the production `veritas.users` and
  `veritas.employerGroup` collections. Both approved synthetic pilot groups
  were absent from the production membership source when checked. Confirm the
  employer-group IDs, claims-engine client IDs, and accounts approved for a
  production pilot. Confirm their stored page roles. Configure the candidate
  API and frontend origin, then repeat sign-in with and without an
  organization, direct-link and role checks, claims and file isolation, and
  contract permissions on the exact production-configured release candidate.
- [ ] **Historical exposure follow-up.** Have the security owner record the
  incident assessment and sign-off. Account for access to the affected journal
  and any retained exports or copies, and record evidence-retention decisions.
  The key rotation and session invalidation are complete.
- [ ] **Audit and decommissioning inputs.** The reviewed 837 workflow submits
  pricing claims with an empty line-audit findings map. The last staging review
  found zero decommissioning feed mappings across ten client configurations.
  Confirm the live index and code, flag, and effective-date fields. Wire audit
  findings and verify review-only, explicitly configured denial, and full and
  partial service-date overlap outcomes before enabling those rules for
  customer claims. [837 intake conversion](https://github.com/cericVeritas/veritas/blob/e3912b1b86ed930d7317ec53b0c540bee3239860/claims-engine/src/main/java/com/veritasallies/claims/workflow/WorkflowStages.java#L138) ·
  [Pricing claim defaults](https://github.com/cericVeritas/veritas/blob/e3912b1b86ed930d7317ec53b0c540bee3239860/claims-engine/src/main/java/com/veritasallies/claims/x12/Claim837.java#L81)
- [ ] **837 upload routing.** Some redesigned pages still mount the legacy
  drag-and-drop handler and can send files to `/api/file/upload`. Route 837s
  through the claims workspace and verify the existing client-specific CSV and
  flat-file paths. The hosted pilot has intake and outbound delivery disabled.
  Repeat end-to-end upload and delivery checks on the production-configured
  candidate. [Frontend drop handler](https://github.com/cericVeritas/veritas-dashboard/blob/da9576853dcb3bb86b95f70c906040d33932a0d2/src/App.js#L122) ·
  [Legacy upload endpoint](https://github.com/cericVeritas/veritas-dashboard/blob/da9576853dcb3bb86b95f70c906040d33932a0d2/src/hooks/useData.js#L393)
- [ ] **Reproducible deployment and rollback.** The last production hosting
  review recorded manually deployed Amplify `dev` job 5. A read-only follow-up
  returned HTTP 404 on all six redesigned routes on the `dev` hostname.
  Capture the hosted pilot changes in committed source and build from pinned
  frontend, API, and claims workflow revisions. Verify the production routing
  and direct links. Retrieve and verify the production rollback bundle, record
  the deployed transaction stack and configuration, and rehearse restoring
  the full release in staging.

### Deployment

- [ ] Close the release blockers and confirm the production hostname, pilot
  organizations, release owner, and rollback owner.
- [ ] Record frontend, middleware, and Java SHAs, artifact checksums, deployed
  versions, and configuration versions. Verify authentication and database
  log redaction in the exact assembled release and rollback artifacts. Confirm
  the API build selected for either path uses the current signing key.
- [ ] Rehearse deployment and rollback in staging. Validate tenant and contract
  migration, pricing feeds, backup restoration, and alerts for failures,
  throttling, and delayed delivery. Agree on operational thresholds.
- [ ] After release approval, deploy the backend first, verify existing clients,
  and deploy the production-configured frontend to Amplify `dev`. Enable the
  redesigned workflow for the approved pilot organizations first.

### Verification

- [ ] Confirm the served revision, production API origin, login redirects, and
  HTTP 200 for all six redesigned direct links. Verify default Contract Portal
  page access for an unaffiliated user and tenant data and rate permissions
  with two organizations and a read-only account.
- [ ] Run synthetic Professional and Institutional 837s. Check pricing-source
  selection, fallback, contract precedence, audit and decommissioning outcomes,
  HCP reconciliation, existing HCP passthrough, 999 validation, and claim holds.
- [ ] Exercise browser, SFTP, and Dropbox intake. Check archiving, every artifact
  destination, retries, and exclusion of held claims from the returned 837.
  Compare latency, memory, throttling, and queue age with the agreed thresholds.

### Rollback

- [ ] Pause pilot intake and outbound delivery on an isolation, pricing, routing,
  or operational threshold failure.
- [ ] Restore the verified Amplify bundle and the recorded API and workflow
  versions. Keep the current signing key and use a build with both log fixes.
  Preserve in-flight executions, archived originals, holds, and delivery
  receipts.
- [ ] Reconcile by submission ID and S3 object version before replay. Confirm
  which outputs recipients received and rerun the previous-release smoke checks
  before reopening intake.
