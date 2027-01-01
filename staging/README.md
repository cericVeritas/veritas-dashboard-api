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
`services/verifyPassword.cjs`, `services/featureRoles.cjs`, and
`services/invitationMailSecret.cjs` at those relative paths in the Lambda ZIP.
The package bundles the SES client and S3 presigner. The Lambda Node.js runtime
provides the other AWS SDK clients. Deploy
`fiducia360-preview.yaml` with an immutable CodeKey, the
`SubmissionListFunctionArn` output from the staging transaction stack, and
the staging claims engine's OpenSearch URL and read-only secret ARN.

Set `StagingInvitationMailSecretArn` on the isolated account stack to a
Secrets Manager JSON secret with `transport` set to `ses` and `from` set to
the approved staging sender. The middleware uses its existing SES role to
send invitations. The legacy SMTP mailer reads `INVITATION_MAIL_SECRET_ARN`
and expects `transport` set to `smtp` with `from`, `host`, `port`,
`username`, and `password` in the secret. Grant the legacy service role
`secretsmanager:GetSecretValue` for that secret. Port 587 requires STARTTLS,
and port 465 uses implicit TLS.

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

## Group-scoped pre-release membership

Production account ownership follows `veritas.users.accountId[]`,
`veritas.accounts._id`, and `veritas.employerGroup.accountId`. The selected
account will scope access to claims, files, settings, contracts, analytics,
and TPA administration. Account-scoped membership, Employer Group
management, and team administration remain production release work.
[Production pilot proposal](production-pilot-proposal.md)

The existing isolated pilot uses `FIDUCIA360_MEMBERSHIP_SOURCE=mongodb` on
middleware and `CLAIMS_ENGINE_ORGANIZATION_CLIENTS` on middleware and
Analytics. That map binds synthetic `employerGroup._id` values to distinct
claims-engine client IDs. `MEMBERSHIP_MONGO_SECRET` references the isolated
Secrets Manager JSON secret with `uri` and `database` fields. The pilot uses
read-only MongoDB access over TLS and its own `SESSION_SIGNING_SECRET`.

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

The staging stack and the [isolated account-aware pilot](#account-aware-pre-release-chrome-evidence)
use synthetic account memberships. The switcher and Employer Groups workspace
use the active account from the session. The original Mongo-backed pre-release
build uses group-scoped membership. Verify authorized production account
memberships and claims-engine partition ownership on the production-configured
candidate.

## Staging MongoDB membership resolver

The `fiducia360-staging-mongo-membership` stack uses the isolated non-production
DocumentDB network and the dedicated `fiducia360_staging_membership` database.
The private resolver checks credentials and reads account grants for the five
synthetic `mongo-*@staging-fixture.fiducia360.invalid` users. The staging
middleware uses that resolver when `StagingMongoResolverArn` is set. Other
staging sign-ins use the synthetic session directory.

The resolver requires an account ID on the user, an active grant for that
account, and an approved account-to-client mapping. Page roles and admin
authority come from that account's grant. The staging workspace checks the
active session before reading Employer Groups. Team reads include current
MongoDB fixture grants. The fixture directory controls their membership and
role changes.

The [resolver stack](fiducia360-staging-mongo-membership.yaml) can temporarily
enable `Bootstrap` to load the five staging users and two accounts. The
bootstrap uses the isolated cluster's admin secret and reads only the fixture
users from the staging directory. Disable `Bootstrap` and clear
`ClusterAdminSecretArn` after verifying the dedicated reader role. The resolver
uses the read-only credential at runtime.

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

The separate account-aware pre-release site enables uploads for its two
synthetic fixture clients. It stages 837s and legacy flat files in a dedicated
bucket. EventBridge routes versioned 837 uploads under those clients' intake
prefixes to the isolated claims engine. The legacy flat-file path continues to
stage files separately. [Hosted Chrome upload evidence](#hosted-chrome-upload-verification) ·
[Claims processing and delivery evidence](#pre-release-837-pricing-reconciliation-and-delivery)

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

## Customer onboarding rehearsal

The redesigned portal exposes Customer Onboarding at
`/admin/customer-onboarding` only to dedicated staff identities. Use the
[isolated account stack](fiducia360-pre-release-accounts.yaml) with
`REACT_APP_CLAIMS_ENGINE_ENABLED=true` and
`REACT_APP_ACCOUNT_WORKSPACE_ENABLED=true` in the React build. Set
`CustomerOnboardingStaffIds` to the immutable IDs of authorized synthetic
staff users in the stack's session directory. Set
`CustomerOnboardingClientIds` to preassigned synthetic claims client IDs
reserved for this rehearsal. Use IDs distinct from both legacy fixture
clients. The middleware requires the synthetic pre-release realm with
claims intake disabled. The stack defaults leave onboarding disabled.

A staff user chooses an available client and records the customer name
and first administrator. The stack reserves that client for one new
account. If issuing the invitation fails, retry from the customer row
to reuse the account. In the isolated stack without email configured,
use a synthetic `.invalid` address and the returned signup link. After
redemption, sign in with the invited account and send the read-only
analyst invitation from Employer Groups → Team Members. Each recipient
completes their profile before signing in.

Run `node --test staging/test/customerOnboarding.test.cjs` from the API
repo root to repeat the two-customer rehearsal. It uses the real API
routing, signup, and Express sessions, with isolated in-memory AWS
adapters and captured invitation emails. It checks profile creation,
single-use links, failed-email retry, group and contract permissions,
and cross-account denial for groups, claims, and artifact download links. The
[production pilot proposal](production-pilot-proposal.md#first-customer-pilot-onboarding-plan)
tracks approvals for live customer onboarding and routing.

## Production readiness checklist

**The [production accountless pilot](#production-accountless-pilot-go-live) is live.** Customer onboarding follows separate activation checks.

The production JWT hotfix and key rotation were completed on December 14,
2026. Hosted pre-release sign-in and Contract
Portal permissions passed with synthetic users on December 18 ET. The staging
account workspace and the [isolated account-aware Chrome checks](#account-aware-pre-release-chrome-evidence)
passed on December 19 ET. The [MongoDB-backed staging Chrome checks](#mongo-based-fixtures-in-staging-chrome)
passed with the deployed resolver. The [production pilot source check](#production-pilot-source-verification)
verified the membership model and both production test records. The
[customer onboarding Chrome rehearsal](#customer-onboarding-chrome-evidence)
passed for Harbor Benefits TPA and Cedar Claims TPA on December 20 ET.
Both pilots passed the [real inbox rehearsal](#customer-onboarding-real-inbox-evidence)
on December 20 ET. Four messages arrived in the private pre-release inbox,
and all four recipients redeemed their signup links and passed the account
isolation checks. The [pilot candidate review](#pilot-candidate-review)
records the review baseline and staging routing checks. The
[Harbor and Cedar membership rehearsal](#harbor-and-cedar-account-membership)
passed on December 21 ET with account switching, per-account roles, and
data isolation backed by the private pre-release directory. The follow-up
[DocumentDB invitation and role checks](#documentdb-analyst-invitations-and-role-changes)
verified delivery to both synthetic inboxes, signup, and role changes on
existing sessions. A [pre-release Chrome rehearsal](#harbor-and-cedar-chrome-rehearsal)
verified signup and role isolation for both pilots after correcting the
frontend API origin. The [staff provisioning API rehearsal](#pre-release-staff-provisioning)
verified account creation, first-admin signup, and DocumentDB account isolation.
The [staff provisioning Chrome rehearsal](#harbor-and-cedar-staff-provisioning-in-chrome)
verified the same onboarding flow with fresh Harbor and Cedar customers and
signup links delivered to the private pre-release inbox on December 23 ET.
The [MongoDB driver upgrade](#pre-release-mongodb-driver-upgrade) cleared
the pre-release middleware dependency scan and passed a fresh DocumentDB
sign-in, emailed signup, and account isolation rehearsal.
The [frontend dependency update](#pre-release-frontend-dependency-update)
passed both pnpm audits, all 36 frontend tests, and Chrome staff sign-in
and onboarding. The [Price Lookup fix](#pre-release-price-lookup-verification)
resolved the `503` and verified facility and non-facility rates for both
a CPT and an HCPCS code in Chrome.
The [Java submissions-list update](#pre-release-java-submissions-list-dependency-update)
cleared the pre-release Maven findings and verified filtered listing,
pagination, and account isolation through the hosted API.
The [legacy API dependency update](#pre-release-legacy-api-dependency-update)
cleared both npm audits and passed all 75 API tests on Node.js 22. The
hosted pre-release smoke test passed Express sign-in, account switching,
and account isolation.
The [invitation mail update](#pre-release-invitation-mail-secret-verification)
removed the embedded SMTP credential from the legacy mailer. A synthetic
invitation sent through the Secrets Manager-configured pre-release middleware
arrived in the private inbox and its signup link was redeemed successfully.
The [SMTP rotation rehearsal](#pre-release-smtp-rotation-rehearsal) repeated
delivery and single-use signup with the same SES configuration. The
[legacy mail hotfix and rollback rehearsal](#pre-release-legacy-mail-hotfix-and-rollback)
also verified the legacy signup route and confirmed that an outstanding
invitation could still be redeemed after new invitations were disabled.
The [production SES setup](#production-ses-identity-and-sending-access)
verified the sender, all six DNS records, and production sending access
in `us-east-1`. The SMTP cutover and credential rotation are pending.
The [hosted Chrome upload verification](#hosted-chrome-upload-verification)
confirmed account-scoped 837 intake and legacy flat-file uploads for the two
synthetic fixture accounts. The [isolated 837 smoke test](#pre-release-837-pricing-reconciliation-and-delivery)
verified Professional and Institutional pricing against live OpenSearch, HCP
reconciliation, archiving, and all three account-scoped downloads for each
submission. The [Chrome 837 smoke test](#pre-release-chrome-employer-groups-837-smoke-test)
verified that drops on Employer Groups queued in Audit and Reprice for both
synthetic accounts. HCP reconciled in both returned 837s, and Chrome saved
all six artifacts. The [pre-release 837 audit verification](#pre-release-837-audit-verification)
confirmed internal review by default and line-level HCP `00` only for
explicitly configured audit denials. Both approved client IDs passed
[isolated pre-release SFTP verification](#pre-release-pilot-sftp-verification)
for intake, original archiving, and delivery of the 837, 999, and exception
report. The [empty-workspace rehearsal](#harbor-and-cedar-empty-workspace-verification)
verified account-scoped Employer Groups and Team Members for both synthetic
pilots. The [Chrome check](#harbor-and-cedar-empty-workspace-chrome-check)
confirmed empty group lists, administrator controls, read-only restrictions,
and account isolation for Harbor and Cedar.
Calvin Eric approved the production resource names, encryption and recovery
settings, and the resolver, writer, and provisioner grants and secret bindings
for both empty pilot workspaces.
The [production pilot workspace stack](#production-pilot-workspace-verification)
created the verified DynamoDB table, private S3 bucket, KMS key and alias,
and three Secrets Manager entries in `788082721267`, `us-east-1`.
The [production DocumentDB network](#production-documentdb-network-verification)
is deployed and verified, including its private subnets, security groups,
ingress rule, and Secrets Manager endpoint. Calvin Eric verified the three
DocumentDB principals and their grants through private Session Manager.
The [provisioning results](#production-documentdb-principal-and-secret-verification)
record the current secret versions and relay cleanup. AWS verified the
[deployed IAM roles and exact secret bindings](#production-pilot-runtime-iam-verification).
All three private Lambdas passed the [live authentication and read checks](#production-pilot-lambda-authentication-verification).
Both synthetic accounts passed the [isolated pre-release rehearsal](#pre-release-documentdb-write-and-account-isolation-rehearsal)
and the [private production DocumentDB rehearsal](#production-documentdb-write-and-account-isolation-rehearsal).
The [hosted Chrome review](#hosted-harbor-a-and-cedar-b-chrome-isolation-and-cleanup)
verified team, group, claim, and document isolation against the approved
stores. Independent cleanup checks found zero fixtures or probes. The
[hosted Contract Portal retest](#hosted-contract-portal-retest-and-cleanup)
verified the `appliesTo` fix and contract isolation for both accounts.
Compass and AWS checks confirmed zero fixtures after cleanup. AWS verified
the [production Contract Portal tables and IAM roles](#production-contract-portal-storage-and-iam).
The [isolated pre-release runtime](#pre-release-contract-portal-scoped-runtime) passed admin
rate changes, analyst write denials, and account and history isolation.
AWS verified the [initial production Contract Portal runtime](#verified-paused-production-contract-portal-runtime).
The [live production pilot](#production-pilot-signup-verification) routes
signup through the private writer and uses the published read-only resolver.
Chrome verified email redemption, sign-in, and Contract Portal-only access
for one synthetic user without an account. The [production Contract Portal
rehearsal](#production-contract-portal-rehearsal) passed Harbor A and Cedar B's
Chrome and API checks on version `3`. The pilot returned to version `2`,
and cleanup confirmed zero of the 14 rehearsal fixtures remained. The
[portal v2 accountless smoke test](#portal-v2-accountless-go-live-smoke-test)
passed signup, email redemption, and access isolation at the approved
zero-user hostname `pilot.fiducia360.io`. The
[verified zero-user build](#verified-zero-user-candidate-rebuild) passed the
repeatable rebuild and test checks from pinned GitHub commits. The
[isolated pre-release rehearsal](#isolated-pre-release-zero-user-deployment-and-rollback)
passed signup and accountless access on v2 and restored the original
pre-release portal v1. The [December 29 production preflight](#december-29-zero-user-production-preflight)
passed during the approved window with Calvin Eric as release owner and rollback
operator. The [hosted workspace review](#december-29-hosted-membership-workspace-and-recovery-review)
verified the accountless surface and found missing workspace grants. The
[isolated Harbor and Cedar recovery rehearsal](#december-29-harbor-and-cedar-isolated-recovery-rehearsal)
passed both restore paths and verified cleanup. The
[December 30 production backup verification](#december-30-production-backup-verification)
confirmed the first S3 continuous restore range, the first scheduled DynamoDB
copy with the approved key and 90-day retention, and restoration of the
original daily schedules. The [release blockers](#release-blockers) include
scoped recovery access, the primary DynamoDB snapshot key discrepancy,
production pricing and claims checks, security sign-off, legacy SMTP cutover
and credential revocation, and full-release deployment and rollback.
The [latest isolated Chrome rehearsal](#isolated-pre-release-role-and-invitation-rehearsal)
passed visitor signup, staff provisioning, emailed invitation redemption,
and account-scoped Employer Groups permissions on the redesign commits.
The [private production candidate](#private-production-role-based-access-candidate) verified four published Lambda
versions, DocumentDB reads over private TLS, and scoped runtime policies.
The public pilot still routes to portal v2. Customer identities, mailboxes,
and partner routing are tracked in the
[customer pilot activation checks](#customer-pilot-activation-checks).
[Approved onboarding decisions](#approved-production-onboarding-decisions) ·
[Approved claims routing](production-pilot-proposal.md#approved-pilot-claims-routing)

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

#### Account workspace staging evidence

- [x] **Account switching.** A synthetic analyst authorized in A and B switched
  from A to B and back through the live staging API. Each selection applied
  that account's page roles and permissions. Switching to an unassigned
  account was denied. Revoking B invalidated the B session while A access
  continued. Separate synthetic 837 submissions and contracts confirmed
  account-scoped lists and downloads.
- [x] **Analyst invitation email.** A TPA admin sent a signup link through the
  Amazon SES mailbox simulator using `invitations@staging-mail.fiducia360.io`.
  The analyst redeemed the emailed link and received one active read-only
  membership in the inviting account. Redemption with a different email or
  account and reuse of the link were denied. The API rejected access to the
  other account and analyst write attempts. Verified DKIM and the return path,
  and confirmed the send receipt and redemption record. The staging SES account
  remains in the sandbox. [Staging invitation signup route](https://staging.d14ehiegu4hr4c.amplifyapp.com/accept-invitation)
- [x] **Employer Groups claim and document linking.** In staging Chrome,
  Account A created a group with 10 covered lives, linked an individual claim
  from its synthetic 837, and opened the submission results. A uploaded, linked,
  and downloaded a synthetic document. Its SHA-256 matched the upload. Account B
  saw its own linked records. The staging API returned HTTP `403` for direct
  reads and download requests targeting A's group and HTTP `404` for attempts
  to link A's claim or document to B's group. The staging API let a read-only
  synthetic user view linked records and denied link writes.
  [Staging Employer Groups](https://staging.d14ehiegu4hr4c.amplifyapp.com/organizations)
- [x] **Staging release evidence.** All 63 backend and 31 frontend tests passed.
  Amplify staging job 26 deployed revision `group-linking-81e9b4961bfa3ca1`.
  The Employer Groups direct link returned HTTP `200`, and the document-upload
  preflight returned HTTP `204`. The deployed staging middleware ZIP used
  SHA-256 `b7aa10cc404a82d40a3953a38d6a0aed503b55cc0337f41ef9d636bf376ccb00`.

#### Mongo-based fixtures in staging Chrome

The December 20, 2026 ET baseline used the staging session directory and
synthetic fixtures modeled on the local `accounts`, `users`, and
`employerGroup` structures. The latest Chrome run repeated the checks with
the deployed private MongoDB resolver. The fixture set has five synthetic
users and four employer groups split across two staging accounts. One user
has no account.
[Staging MongoDB resolver](#staging-mongodb-membership-resolver) ·
[Staging Employer Groups](https://staging.d14ehiegu4hr4c.amplifyapp.com/organizations)

- [x] **Account switching and per-account roles.** The MongoDB-backed user
  switched from A administrator to B reader and back. The B session hid group
  creation and editing, Team Members, Map View, Data Feed, and Settings.
  Opening Map View directly in B showed **Access unavailable**. Switching
  back to A opened the same URL and restored its administrator controls.
- [x] **Employer Group isolation.** Chrome refreshed the group list on each
  switch. A showed New employer and Small employer from the fixture set.
  B showed Mid-size employer and Large employer. A's Team Members roster
  showed only A's fixture members. The live staging API authenticated all five
  MongoDB fixture users and denied foreign group reads and reader group writes.
- [x] **Contract Portal without an account.** The MongoDB-backed unaffiliated
  user signed in and opened Contract Portal from both the menu and the direct
  link. Chrome showed the membership-required notice and withheld contract
  records and rate controls. The Employer Groups direct link showed **Access
  unavailable**. [Staging Contract Portal](https://staging.d14ehiegu4hr4c.amplifyapp.com/contract)

The deployed middleware ZIP had SHA-256
`85e0c40644a74334448821d55da62dda6d9ced8e6668be8734aaf6baf31ac8ef`. The private resolver
used a read-only credential for the staging fixture database, and the
temporary bootstrap was removed. Production Amplify `dev` remained on job
`0000000005`.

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

These checks cover the deployed group-scoped sessions. The local reference
records for Veritas and Adroit both point to Connexure's account. The
production account isolation gate requires two distinct TPA accounts.

### Account-aware pre-release Chrome evidence

Verified December 19, 2026 ET with two synthetic TPA accounts at a dedicated
HTTPS origin. Synthetic TPA A used `fiducia-prerelease-a` and Synthetic TPA B
used `fiducia-prerelease-b`. The pilot has its own session directory, claim
index, and private artifact bucket. [Employer Groups pilot](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/organizations) ·
[Account pilot template](fiducia360-pre-release-accounts.yaml)

- [x] **Account switching.** The Employer Groups direct link opened in Chrome.
  Switching from A administrator to B reader refreshed the active account,
  employer groups, and available controls. Switching back restored A's
  administrator controls. The B-only administrator could select only B.
- [x] **Admin and read-only controls.** The A and B administrator sessions
  exposed group creation and editing, Team Members, and claim and document
  linking. The A administrator saw Create, Edit, and Deactivate in Contract
  Portal. The standalone A reader and switched B reader could open their
  linked claims and see their document download controls. Chrome hid group,
  team, and link write controls from both readers. The A reader saw the
  account's contract and History control. Create, Edit, and Deactivate were
  hidden.
- [x] **Claim and document isolation.** Each account showed only its own linked
  claim and document. Chrome downloaded both repriced 837s and both linked
  documents. All four files matched their synthetic fixtures byte for byte. In each
  direction, direct API requests for the other account's group claims or
  linked-document download returned `403`. Requesting the foreign 837 through
  the caller's own account returned `404`.

The pilot uses seeded claim results. Customer intake and outbound delivery
are disabled. Production Amplify `dev` remained on job `0000000005`.

### Customer onboarding Chrome evidence

Verified December 20, 2026 ET in Chrome on the isolated account-aware
pre-release site. The hosted frontend served revision `09aeea5` and the
middleware ran revision `e28e248`.
[Customer Onboarding](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/admin/customer-onboarding) ·
[Frontend revision](https://github.com/cericVeritas/veritas-dashboard/commit/09aeea535fd7ccc13b60570fe80de6915d901a28) ·
[Middleware revision](https://github.com/cericVeritas/veritas-dashboard-api/commit/e28e24865096815e2bb2e3d0eb3e178d2672d388)

| Synthetic customer | Reserved pre-release claims-engine `clientId` | Administrator signup | Analyst signup | Employer group created in Chrome |
| --- | --- | --- | --- | --- |
| Harbor Benefits TPA | `onboard-harbor-e30584a0` | Profile created and sign-in verified | Profile created and sign-in verified | Harbor Test Employer, 10 lives |
| Cedar Claims TPA | `onboard-cedar-e30584a0` | Profile created and sign-in verified | Profile created and sign-in verified | Cedar Test Employer, 12 lives |

- [x] **Staff provisioning and signup.** A dedicated staff user opened the
  onboarding direct link, assigned one reserved client to each new
  account, and issued both administrator signup links. Each administrator
  completed signup in Chrome. The staff list showed `Profile created`
  for both accounts with their respective client IDs.
- [x] **Administrator access.** Each administrator signed in to their own
  account, created its employer group, and issued an analyst invitation
  from Team Members. Both saw the Create contract control. Chrome denied
  the staff onboarding direct link for both administrators.
- [x] **Analyst access and isolation.** Both analysts redeemed their links
  and signed in with their own account selected. Each saw their own
  employer group and read-only Contract Portal. Chrome hid the other
  customer's group, Team Members, group creation, and contract write
  controls. The staff onboarding direct link was denied to both analysts.

The Chrome run used synthetic signup links and verified the stored
pre-release account-to-client assignments. Customer intake and outbound
delivery were disabled. Production email delivery, API write enforcement,
and claims routing still require verification on the production-configured
candidate.

### Customer onboarding SES evidence

Verified December 20, 2026 ET through the isolated pre-release API. The
approved sender `invitations@staging-mail.fiducia360.io` sent invitations
through the Amazon SES mailbox simulator. Fresh accounts represented
Harbor and Cedar for the email rehearsal. SES accepted all four sends, and
each stored invitation had a unique SES message ID and redemption timestamp.
[Isolated signup route](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/accept-invitation)

| Synthetic customer | Reserved pre-release claims-engine `clientId` | First administrator | Read-only analyst |
| --- | --- | --- | --- |
| Harbor Benefits TPA | `onboard-harbor-email-mxwraizu` | SES accepted, signup redeemed, signed in | SES accepted, signup redeemed, signed in |
| Cedar Claims TPA | `onboard-cedar-email-mxwraizu` | SES accepted, signup redeemed, signed in | SES accepted, signup redeemed, signed in |

- [x] Each link could be redeemed once using its invited email and account.
  Redemption with a different email or account and reuse of a redeemed
  link were denied in all four cases.
- [x] All four profiles had exactly one active membership, in their own
  account and claims-engine client partition. The API denied requests to
  read the other account's employer groups and submissions or select
  the other account at sign-in or through account switching.
- [x] Both administrators created an employer group and invited their
  analyst. Both analysts read their own employer groups, submissions,
  and Contract Portal results. The API denied group creation, team
  invitation access, and contract writes for the analysts. It denied
  staff onboarding access for all four customer users.

Customer intake and outbound claims delivery were disabled during the
simulator rehearsal.

### Customer onboarding real inbox evidence

Verified December 20, 2026 ET. The approved sender
`invitations@staging-mail.fiducia360.io` delivered all four invitations to
`pilot-inbox.staging-mail.fiducia360.io`, the private inbox dedicated to
isolated pre-release. Each received message ID matched its SES send
record. The signup links were retrieved from those messages and redeemed.
[Private inbox template](fiducia360-pre-release-invitation-inbox.yaml) ·
[Pre-release sender permissions](fiducia360-pre-release-accounts.yaml)

| Synthetic customer | Reserved pre-release claims-engine `clientId` | First administrator | Read-only analyst |
| --- | --- | --- | --- |
| Harbor Benefits TPA | `onboard-harbor-inbox-mxwro0oa` | Received, redeemed, signed in | Received, redeemed, signed in |
| Cedar Claims TPA | `onboard-cedar-inbox-mxwro0oa` | Received, redeemed, signed in | Received, redeemed, signed in |

- [x] **Redemption and membership.** All four recipients signed in after
  redeeming their invitation. Each profile had exactly one active
  membership with the expected account, claims-engine client, and role.
  The API denied redemption under the wrong email or account and reuse
  of a redeemed link.
- [x] **Account isolation and read-only access.** Both administrators
  created an employer group and sent their analyst invitation. The
  analysts could list their own employer groups, submissions, and contracts.
  The API denied cross-account group and submission reads, selection of
  the other account at sign-in or through account switching, and analyst
  group creation and contract writes. Staff onboarding was denied to
  all four customer users.

The isolated pre-release delivery check passed. Delivery to approved
pilot mailboxes and authorization checks on the production-configured
candidate remain release gates.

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

### Production security incident follow-up

Calvin Eric accepted ownership of the security review and approved the
retention plan on December 31, 2026. Preserve the raw evidence in place
while the access and export reviews and the preservation-hold check are
open. Review raw evidence by January 30, 2027. Keep the sanitized incident
record under the approved incident retention schedule or for 12 months
from closure if no schedule applies. Any whole-thread deletion requires
separate approval.

| Evidence | Verified | Still open |
| --- | --- | --- |
| Legacy JWT journal | The cutover record confirms the former key appeared in 17 journal entries. CloudTrail recorded 19 root-authorized EC2 Instance Connect key pushes for `ec2-user` on December 14. The scoped AWS inventory found no direct snapshots or AWS Backup recovery points for the running host and its current volume. | Confirm effective Linux journal readers, retention and forwarding, and any host exports through a named read-only session. The available AWS session is root and the instance is outside Session Manager. The current root volume is unencrypted and needs a recorded disposition. |
| Compass transcript | The local Codex transcript retains six distinct password hashes across two captures. Its Windows permissions allow the workstation owner, Administrators, SYSTEM, and two local Codex sandbox identities to read it. No additional matches were found in 96 scoped local files. The connected Veritas Allies Business profile showed no current shared links, and the local Codex thread has no project assignment. | The Business admin console showed no thread-level reader or export history. Historical sharing, independent copies, and actual readers remain unverified. Confirm retained copies with the workspace administrator or provider. |

The AWS key-push events establish a connection path. They do not establish
who read the journal. Workspace membership or a current empty share-link
list does not establish the transcript's historical audience. No evidence
was deleted or exported during the review.
[AWS CloudTrail event history](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/view-cloudtrail-events.html) ·
[ChatGPT Business sharing and privacy](https://help.openai.com/en/articles/8798634-managing-data-sharing-and-privacy-in-chatgpt-business)

### Production pilot source verification

On December 20, 2026 ET, a temporary pre-release verifier confirmed TLS and
effective read-only access to `veritas.accounts`, `veritas.users`, and
`veritas.employerGroup`. The production user model defines `users.accountId[]`
for account membership. Sign-in reads `users.roles[]` at the user level, and
`employerGroup._admins` applies to an employer group. Calvin confirmed that
production has no onboarded users attached to an account and that the two
existing accounts are test records. The live check found zero scoped role
grants for the test records and no separate grant catalogue among the
collections checked.

| Test record in production | `accounts._id` | Linked users | Scoped role grants | Employer groups | Client ID found in checked fields |
| --- | --- | ---: | ---: | ---: | --- |
| Account1 | `698c034512a93c6a01f60639` | 0 | 0 | 0 | None |
| Evidium | `6a5a3251c8349a1e56aac22a` | 0 | 0 | 0 | None |

The AWS inventory across 17 enabled regions identified the staging
claims-engine registry. The Evidium bucket held zero entries under
`config/clients/`. The authoritative production registry and client
assignments for the first customer pilot remain open. The temporary verifier was removed. Production Amplify `dev`
remained on job `0000000005`.
[Production pilot source evidence](production-pilot-proposal.md#production-verification-on-december-20-2026-et)

### Pilot candidate review

The December 21, 2026 ET review baseline includes the portable
same-origin frontend build from `09aeea5`, the pre-release middleware from
`e28e248`, and the Java submissions-list package. The three deployed
pre-release reference artifacts matched their Lambda code digests. The
portable frontend passed local direct-link checks.
[Candidate revisions and checksums](production-pilot-proposal.md#pilot-candidate-verification-on-december-21-2026-et)

- [x] **Account permissions.** Both Harbor and Cedar administrators and
  analysts signed in with one active membership each. The isolated API
  denied cross-account group and submission reads, unauthorized account
  switching, and staff onboarding access. Analysts could read their own
  records. The API denied analyst group creation, team access, and contract
  writes. A dual-account fixture switched from administrator in A to
  read-only analyst in B and back with the corresponding permissions.
- [x] **Claims reads and downloads.** The isolated API used the Java listing
  Lambda and active `RecentSubmissions` index. Each seeded partition listed
  its own submissions and served its own synthetic 837. Cross-account
  routes returned `403`, and a foreign file requested through the caller's
  own account returned `404`. Isolated claims intake was disabled.
- [x] **Staging workflow routing.** Verified the active staging workflow
  definition and existing outputs for two distinct test clients. Both
  client destinations contained an 837 and exception report. The test client
  with 999 enabled had a 999, and the other client's listed outputs contained
  none. Production client assignments and end-to-end delivery still require
  verification on the production-configured candidate.

#### Harbor and Cedar account membership

Verified December 21, 2026 ET against the hosted isolated pre-release API.
The private resolver reads `accounts` and `users` in the synthetic
`fiducia360_pilot_accounts` DocumentDB database. It matches
`users.accountId[]` to active `users.accountGrants[]` and uses
`users.defaultAccountId` when the grant is active. The sign-in and roster
resolver credential has only the `read` role on that database. The temporary
bootstrap and its administrative secret grant were removed after seeding.
Production was unchanged.
[Resolver stack](fiducia360-pre-release-account-membership.yaml) ·
[Hosted pre-release Employer Groups](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/organizations)

- [x] **Sign-in and account switching.** Each pilot's admin and analyst
  signed in with one active membership. The shared test user defaulted to
  Harbor as an administrator, switched to Cedar as a read-only analyst,
  and switched back to Harbor. Effective page grants followed the
  selected account, including access to Settings in Harbor. Requests to
  switch into an unassigned account returned HTTP `403`.
- [x] **Per-account permissions.** Each administrator saw the three
  authorized members in its own Team Members roster. Both read-only
  analysts could view their account's records and download its files.
  Their group creation, team roster, contract creation and deactivation,
  and group link-write requests returned HTTP `403`. The shared user's
  Cedar session also rejected group and contract writes. In this read-only
  baseline, workspace invitations for directory-managed accounts returned
  HTTP `409`. The follow-up below verified the DocumentDB write path.
- [x] **Data isolation.** Each account saw its own submissions, 837
  downloads, Employer Groups, linked claims and documents, contracts,
  and dashboard totals. Administrators linked the
  synthetic claims and uploaded and linked one document per account.
  Both accounts downloaded their own seeded 837 and verified that the
  linked document matched its upload. Direct foreign account routes returned
  HTTP `403`. Foreign resource IDs supplied through an authorized account
  path returned HTTP `404` for artifacts, documents, claim links,
  contracts, and contract history.

| Synthetic account | Pre-release claims-engine `clientId` | Priced claims | Billed | Savings |
| --- | --- | ---: | ---: | ---: |
| Harbor Benefits TPA | `onboard-harbor-inbox-mxwro0oa` | 1 | $125.00 | $75.00 |
| Cedar Claims TPA | `onboard-cedar-inbox-mxwro0oa` | 1 | $280.00 | $168.00 |

The hosted site served revision
`fiducia360-pre-release-account-membership-mxxb0717`. The deployed
middleware ZIP SHA-256 was
`8edf9cc820fcabc17653805eced1a94c6ad1a1119cab9c2928f063219df436c4` and
the hosted site ZIP SHA-256 was
`38cd343c1182ddf3a291f14d9296e6fe31d0dfd739d63c285d82dd2241d6cff6`.
All 34 backend and 35 frontend tests passed. This rehearsal used seeded
claim results. Claims intake and outbound delivery stayed disabled.
[API membership source](https://github.com/cericVeritas/veritas-dashboard-api/commit/0c74823b66d22a70153de2314828a598be64cefb) ·
[Frontend team controls](https://github.com/cericVeritas/veritas-dashboard/commit/03bc0b9390105560a71cca39063530bdeffb43cc)

##### DocumentDB analyst invitations and role changes

Verified December 21, 2026 ET through the hosted isolated pre-release API
and private SES inbox. A separate writer records invitations in
`fiducia360_pilot_accounts.analystInvitations` and applies scoped grants
in `users.accountGrants[]`. Its database credential can read `accounts`
and read, insert, and update `users` and `analystInvitations`. The temporary
writer bootstrap and its administrative secret grant were removed.
[DocumentDB writer stack](fiducia360-pre-release-account-membership.yaml) ·
[Private inbox stack](fiducia360-pre-release-invitation-inbox.yaml)

| Synthetic account | Invitation and signup | Role changes and account isolation |
| --- | --- | --- |
| Harbor Benefits TPA | The administrator sent the invitation. The analyst received it, redeemed it, and signed in. | Harbor's administrator changed, revoked, and restored the analyst's access. The analyst could read Harbor claims and groups. Cedar data and account switching were denied. |
| Cedar Claims TPA | The administrator sent the invitation. The analyst received it, redeemed it, and signed in. | Cedar's administrator changed, revoked, and restored the analyst's access. The analyst could read Cedar claims and groups. Harbor data and account switching were denied. |

- [x] **Single-use signup.** Both invitations were recorded as accepted
  in DocumentDB, and each analyst had one active reader grant for the
  inviting account. Attempts to redeem with the other email address,
  under the other account, or a second time returned HTTP `400`.
- [x] **Role enforcement on existing sessions.** Removing Contract Portal
  access blocked contract reads with HTTP `403` and preserved Employer
  Groups access. Revocation invalidated the existing scoped session.
  Restoring the grant restored access. The other pilot's page roles
  stayed the same, and the API denied attempts to edit its analyst.
- [x] **Roster and invitation isolation.** Each administrator saw only
  their account's roster and invitations. Analysts could read authorized
  account data. The API rejected their invitation and contract writes.

The hosted site served revision
`fiducia360-pre-release-pilot-team-docdb-mxy5v920`. The middleware ZIP
SHA-256 was
`f259983c11ab19c3bfd69f22f324be3667d37e25cc2366b69edad72c9225daa2`,
and the site ZIP SHA-256 was
`d81fe253967a221d54348adfcff479af36bfe5160fc598bf4c9c1114546cdf62`.
All 72 API and 36 frontend tests passed. The rehearsal used two approved
synthetic analyst inboxes. Production was unchanged.
[API invitation and role changes](https://github.com/cericVeritas/veritas-dashboard-api/commit/95dc0f5149f61fac206becd3254ba779c87df1b3) ·
[Frontend invitation and role controls](https://github.com/cericVeritas/veritas-dashboard/commit/965ee41f0dba8b32f2768b7800a6c4c6da05fb5f)

##### Harbor and Cedar Chrome rehearsal

Verified December 21, 2026 ET in Chrome on the isolated pre-release site.
Two fresh synthetic inbox addresses let both analysts redeem new links while
preserving the accepted invitations from the earlier API rehearsal.
[Hosted pre-release Employer Groups](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/organizations)

- [x] **Same-origin frontend.** The previous bundle picked up the local
  development API URL `http://localhost:4444` from `.env`, which triggered
  Chrome's local-network permission prompt during sign-in. The rebuilt
  frontend sets `REACT_APP_VERITAS_API_URL` to an empty string before
  loading the React build so the deployed app uses relative `/api/*`
  requests on its own HTTPS origin. Use `npm run build:pre-release` from
  the frontend repository to apply the same settings. Chrome sign-in and
  signup succeeded through the pre-release API without granting browser
  permissions.
- [x] **Chrome signup and account scope.** Both TPA administrators sent
  invitations from Team Members. Both messages arrived in the private
  pre-release inbox. Both analysts opened their emailed links in Chrome,
  saw the signup confirmation, and signed in to their own account. Each
  saw only its own Employer Group. Each administrator's roster showed
  its own analyst and accepted invitation.
- [x] **Role isolation.** Cedar's administrator removed Contract Portal
  access from the Cedar analyst. The menu item disappeared and the direct
  link showed **Access unavailable**. The Harbor analyst retained Contract
  Portal access and could view its own contract. Harbor's administrator
  removed Analytics access from the Harbor analyst. The menu item
  disappeared and the direct link showed **Access unavailable**. The
  Cedar analyst could still open Analytics.
- [x] **Restoration.** Follow-up API checks confirmed both analysts'
  original page grants were restored, their invitations were recorded as
  accepted, and foreign Employer Groups requests were denied.

The site served revision `fiducia360-pre-release-pilot-team-chrome-mxy6`.
The frontend ZIP SHA-256 was
`196301335e2d161124e5c16dc4c2a28128ba243a0d413c478a3ea57fa8de55d6`.
The middleware ZIP SHA-256 was
`073963d454cdb44f0659585ec3dcc7134d9b7b72d8dc0f666a8a65d1cde32eae`.
All 12 targeted membership and invitation tests passed. Production was
unchanged.
[Same-origin build](https://github.com/cericVeritas/veritas-dashboard/commit/ba77edd11a5cb590a50cbf03a05a3af0914fb9bd) ·
[Chrome test inbox configuration](https://github.com/cericVeritas/veritas-dashboard-api/commit/02c86f35ae1ba5e7ddb51be4926e88597f2e41c4)

### Approved production onboarding decisions

- [x] **Membership model.** Use `veritas.accounts` and `veritas.users` with
  `users.accountId[]` and active `users.accountGrants[]`.
- [x] **DocumentDB grants.** The resolver can `find` accounts and users.
  The invitation and role writer can `find` accounts and `find`, `insert`,
  and `update` users and analyst invitations. The staff provisioner can
  `find` and `insert` accounts. The approved roles apply to these
  collections in `veritas`. Team writes require administrator authority
  in the active account.
  [Approved collection grants](production-pilot-proposal.md#approved-production-membership-secret-layout)
- [x] **Staff provisioner.** Calvin Eric is approved to create the two pilot
  accounts and invite their first administrators once the customers are
  approved.
- [x] **Page roles.** Both pilots will use the tested administrator and
  read-only analyst roles without exceptions.
- [x] **Initial workspace.** Both customer pilots will start with no employer
  groups, documents, or claim submissions.
  [Empty-workspace rehearsal](#harbor-and-cedar-empty-workspace-verification)
- [x] **Production workspace storage.** Approved
  `fiducia360-production-pilot-workspace` and
  `fiducia360-prod-pilot-documents-788082721267-us-east-1` in account
  `788082721267`, region `us-east-1`. Approved DynamoDB on-demand capacity,
  `alias/aws/dynamodb`, 35-day point-in-time recovery, and deletion
  protection. Approved private S3 versioning, SSE-KMS with
  `alias/fiducia360-production-pilot-documents`, and separate document
  prefixes for `f360-pilot-a` and `f360-pilot-b`.
  [Approved storage scope](production-pilot-proposal.md#approved-production-workspace-storage)
- [x] **Production membership secret bindings.** Approved
  `PILOT_MONGO_READER_SECRET`, `PILOT_MONGO_WRITER_SECRET`, and
  `PILOT_MONGO_PROVISIONER_SECRET` for the resolver, writer, and provisioner
  respectively. The approved IAM policy limits each private function to
  reading its matching secret ARN. All three entries remain empty.
  [Approved bindings and exact ARNs](production-pilot-proposal.md#approved-production-membership-secret-layout)
- [x] **DocumentDB target and private network.** Approved
  `docdb-2025-07-17-18-51-07` in VPC `vpc-0f2735e674ffda242`, with private
  subnets `172.31.255.160/27` in `us-east-1a` and `172.31.255.192/27` in
  `us-east-1b`. Approved the dedicated runtime and Secrets Manager endpoint
  security groups, a single TCP `27017` database ingress rule from the
  runtime group, and the endpoint-specific Secrets Manager URL.
  [Deployed network verification](#production-documentdb-network-verification)
- [x] **Claims client IDs and SFTP folders.** Pilot A uses `f360-pilot-a` and
  pilot B uses `f360-pilot-b`. Both have approved, distinct SFTP intake,
  archive, and outbound paths. [Approved layout](production-pilot-proposal.md#approved-pilot-claims-routing)
- [x] **Pre-release routing evidence.** Harbor Benefits TPA mapped to
  `onboard-harbor-inbox-mxwro0oa` and Cedar Claims TPA mapped to
  `onboard-cedar-inbox-mxwro0oa`, with seeded archives and outputs in both
  partitions. The separate `fiducia-prerelease-a` and
  `fiducia-prerelease-b` fixtures verified versioned intake, archiving, and
  all three outbound artifacts.
  [Verified mappings](production-pilot-proposal.md#verified-pre-release-claims-mappings)
- [x] **Approved SFTP layout rehearsal.** Both approved slot IDs used their
  own inbox, archive, and outbound folders in isolated pre-release.
  [Pilot SFTP results](#pre-release-pilot-sftp-verification)

Verify production controls on the production-configured candidate with
synthetic accounts. Apply the customer-specific decisions when activating
each customer.
[Approved details in the pilot proposal](production-pilot-proposal.md#approved-membership-and-provisioning)

### Pre-release staff provisioning

Verified through the hosted pre-release API with Calvin Eric's dedicated
synthetic staff identity. The account provisioner uses a separate
DocumentDB credential with read and insert access to `accounts` in
`fiducia360_pilot_accounts`. The invitation and role writer kept its
approved collection privileges. The temporary database bootstrap and
verification stack were removed after the rehearsal.
[Customer Onboarding](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/admin/customer-onboarding) ·
[Pre-release membership stack](fiducia360-pre-release-account-membership.yaml)

| Synthetic account | Reserved claims-engine client | First-admin result |
| --- | --- | --- |
| Harbor Provisioning Rehearsal TPA | `onboard-harbor-provisioning-mxz21p` | Account created, email delivered, link redeemed, administrator signed in |
| Cedar Provisioning Rehearsal TPA | `onboard-cedar-provisioning-mxz21p` | Account created, email delivered, link redeemed, administrator signed in |

- [x] **Staff account creation.** Calvin's pre-release staff session
  created both account records in DocumentDB and sent each first-admin
  invitation. The Customer Onboarding API reported both invitations as accepted after
  signup. The API rejected unauthenticated access, a mismatched recipient,
  and reassignment of a reserved claims client.
- [x] **First-admin signup.** Both messages arrived in the private
  pre-release inbox. Each link created an administrator profile with the
  tested page grants and one active account membership. Redemption with
  the other account or inbox was denied, and each link could be used once.
- [x] **Account isolation.** Each administrator could create and view an
  employer group and read the team roster in their own account. The API
  denied access to the other account's groups and roster, switching into
  that account, and access to staff provisioning.

All 74 API tests passed. The deployed middleware ZIP SHA-256 was
`3b0059fa90035d0f33af892cc45c62693bc2744884082adef753eae216507831`.
Production was unchanged.

### Harbor and Cedar staff provisioning in Chrome

Verified December 23, 2026 ET in Chrome on the hosted isolated pre-release site.
Calvin Eric signed in with his dedicated pre-release staff identity, created
two fresh synthetic accounts, and sent an invitation to each first administrator.
[Customer Onboarding](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/admin/customer-onboarding)

| Synthetic account | Reserved pre-release claims-engine client | Chrome signup result |
| --- | --- | --- |
| Harbor Chrome Provisioning TPA | `onboard-harbor-provisioning-mxz22c` | Email delivered, signup link redeemed, administrator signed in, and staff view showed `Profile created` |
| Cedar Chrome Provisioning TPA | `onboard-cedar-provisioning-mxz22c` | Email delivered, signup link redeemed, administrator signed in, and staff view showed `Profile created` |

- [x] **Staff provisioning.** The staff view showed each new account with its
  distinct reserved client, intended recipient, and signup status.
- [x] **Emailed first-admin signup.** The initial messages bounced before the
  two synthetic aliases were active on the SES receipt rule. After enabling
  both aliases and clearing their two bounce suppression entries, the resent
  invitations arrived in the private pre-release inbox. Both administrators
  opened the links from those emails and completed signup in Chrome.
  [Pre-release receipt rule](fiducia360-pre-release-invitation-inbox.yaml)
- [x] **Account isolation.** Each administrator's account switcher listed one
  account. Each created a synthetic employer group, and Chrome displayed only
  the group for the signed-in account after both groups existed. The direct
  staff onboarding link returned `Access unavailable` for both administrators.

All 75 API tests passed for the fixture update. The deployed middleware ZIP
SHA-256 was `20be9506b571e49dba2d9c70a5c28eecad6a1d935c56f18093e3f71ca8667c75`.
During the rollout, sign-in briefly failed while the previous Lambda code was
still serving with the expanded fixture configuration. Sign-in passed after
the matching code became active. Production was unchanged.

### Harbor and Cedar empty-workspace verification

Verified on December 25, 2026 through the hosted isolated pre-release API.
Both synthetic pilots started with zero employer groups, documents, and claim
submissions. The workspace table uses `accountId` as its DynamoDB partition
key and `recordKey` as its sort key. The isolated DocumentDB writer stores
team invitations and applies grants to the selected account.
[Workspace stack](fiducia360-pre-release-accounts.yaml) ·
[Membership writer stack](fiducia360-pre-release-account-membership.yaml)

| Synthetic pilot | Pre-release account ID | Pre-release claims client ID | Initial groups, documents, and submissions |
| --- | --- | --- | --- |
| Harbor Empty Workspace TPA | `676c63c1ca7fe42021bf4b83` | `onboard-harbor-provisioning-emptywksp1` | 0 groups, 0 documents, 0 submissions |
| Cedar Empty Workspace TPA | `676c63c144189e04cfb5ce3f` | `onboard-cedar-provisioning-emptywksp1` | 0 groups, 0 documents, 0 submissions |

- [x] **Administrator permissions.** Both first admins redeemed their emailed
  signup links, created an employer group, and updated covered lives from
  5 to 10. Each admin invited the assigned analyst, saw only their own
  roster and invitations, and could change, revoke, and restore that
  analyst's access. Existing sessions reflected the changes.
- [x] **Read-only permissions.** Both analysts redeemed single-use links and
  could view their own account's employer group. The API denied group
  creation and edits, team roster access, invitations, and role changes.
- [x] **Account isolation.** The API denied access to the other pilot's
  groups, team records, and invitations in both directions. It also denied
  switching into the other account and changing the other pilot's analyst
  grant. Changes to one analyst's roles left the other pilot's roles intact.
- [x] **Storage and cleanup.** Both test groups were verified in their own
  DynamoDB partitions, then removed. Both partitions returned zero workspace
  records. The temporary verifier stack was removed.

All 41 pre-release middleware tests passed. Production was unchanged.

#### Harbor and Cedar empty-workspace Chrome check

Verified on December 25, 2026 ET in Chrome Incognito on the hosted isolated
pre-release site. Both administrators and both read-only analysts signed in.
[Pre-release Employer Groups](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/organizations)

- [x] **Employer Groups.** Both administrators saw an empty list. Each
  created a synthetic employer group with 5 covered lives and edited it to
  10. Each analyst later opened their own account's group and saw 10 lives.
- [x] **Team Members.** Each administrator saw their own roster, existing
  invitations, and the invitation form. Both opened the analyst access
  editor and saved the existing grants. The rehearsal kept the grants
  in place and used the existing invitations.
- [x] **Read-only permissions.** Both analysts could open their own group
  and see the empty Linked claims and Linked documents sections. Chrome
  hid controls for group creation and editing, team management, and claim
  and document writes. The earlier hosted API rehearsal verified write
  denials for read-only users.
- [x] **Account isolation.** The account switcher offered only the signed-in
  user's account for all four sessions. The other pilot's test group never
  appeared, and each administrator saw only their own team and invitations.
- [x] **Cleanup.** The two synthetic groups were removed, and each DynamoDB
  workspace partition returned zero records. The test sessions were signed
  out and temporary credential resources were removed.

Production was unchanged.

### Production pilot workspace verification

Change set `pilot-workspace-review-20261227t020645` completed on stack
`fiducia360-production-pilot-workspace` in account `788082721267`, region
`us-east-1`. AWS verified all eight additions in `CREATE_COMPLETE`.
Existing production services and DocumentDB were unchanged.

- [x] **DynamoDB.** `fiducia360-production-pilot-workspace` is `ACTIVE`.
  Verified the `accountId` and `recordKey` keys, on-demand billing,
  encryption with `alias/aws/dynamodb`, deletion protection, and 35-day
  point-in-time recovery.
- [x] **Private S3.** `fiducia360-prod-pilot-documents-788082721267-us-east-1`
  has all four public access blocks, versioning, bucket-owner-enforced
  ownership, TLS-only access, default SSE-KMS, and S3 Bucket Keys.
- [x] **KMS.** `alias/fiducia360-production-pilot-documents` resolves to the
  bucket's enabled key `0667a28c-614b-44fe-a5f7-cbb7abc5cda8`. Automatic
  rotation is enabled.
- [x] **Secrets Manager entries.** The stack created `resolver`, `writer`,
  and `provisioner` under `fiducia360/production/pilot-membership/`, using
  `alias/aws/secretsmanager`. Each now has one verified current version.
  [Current versions](#production-documentdb-principal-and-secret-verification)

[Verified resource ARNs and stack](production-pilot-proposal.md#production-workspace-resource-verification) ·
[Verified secret ARNs](production-pilot-proposal.md#approved-production-membership-secret-layout)

### Private DocumentDB TLS verification

- [x] On December 27, 2026 UTC, the temporary verifier in the private
  pre-release subnet of VPC `vpc-0f2735e674ffda242` reached
  `docdb-2025-07-17-18-51-07` on port `27017`. It negotiated TLS 1.3 and
  verified the cluster hostname and AWS certificate chain.

The probe used no database credentials and issued no queries. The verifier
and its ZIP were removed after the probe. Authentication and effective
grants from the production pilot functions remain pending.
[Private TLS evidence](production-pilot-proposal.md#private-documentdb-tls-verification)

### Production DocumentDB network verification

Change set `pilot-documentdb-network-review-20261227t040848` reached `CREATE_COMPLETE`
on stack `fiducia360-production-pilot-documentdb-network`. AWS verified all
ten network resources in account `788082721267`, `us-east-1`.

- [x] **Private subnets.** `subnet-0829553e6b003284c`
  (`172.31.255.160/27`, `us-east-1a`) and
  `subnet-06489cb3f923dd00e` (`172.31.255.192/27`, `us-east-1b`)
  use local-only route table `rtb-0eb0b04bd5764d848` and have public IP
  assignment disabled.
- [x] **Security groups and database ingress.** Runtime
  `sg-0e42f9e46584a834f` permits outbound traffic to DocumentDB on TCP `27017`
  and Secrets Manager endpoint group `sg-03f460a9a022a9539` on TCP `443`.
  Rule `sgr-07d263a0ae4a53d73` allows database ingress only from the runtime
  group. Existing database rules and attachments were preserved.
- [x] **Secrets Manager endpoint.** `vpce-018e746480afdacdc` is `available` in
  both private subnets, with private DNS disabled. Its policy limits each
  deployed runtime role to reading its matching secret ARN.
  [Endpoint URL and stack](production-pilot-proposal.md#approved-documentdb-target-and-private-network)

AWS confirmed the cluster, endpoint, and pilot runtime ingress after DBA
relay cleanup. All three pilot functions later passed
[private TLS and authentication](#production-pilot-lambda-authentication-verification).

### Approved DocumentDB provisioning plan

- [x] **Owners and DBA sign-in.** Calvin Eric owns the three pilot service
  credentials and authenticated as DBA through private Session Manager.
  The preflight verified the intended cluster and primary writer, DBA
  privileges, and zero user or role name collisions.
- [x] **Private DBA access and timing.** Calvin authorized immediate
  execution in place of the scheduled window. Change set
  `pilot-documentdb-dba-review-20261228t015933` provisioned the temporary
  path on December 28, 2026 UTC.
- [x] **Pre-change snapshot.** The encrypted snapshot
  `fiducia360-pilot-dba-prechange-20261228t023145` for
  `docdb-2025-07-17-18-51-07` was verified `available` before principal
  creation and retained after cleanup.

[Approved plan and rollback](production-pilot-proposal.md#approved-documentdb-provisioning-plan)

### Production DocumentDB principal and secret verification

- [x] **Principals and grants.** Calvin verified all three users in the
  `admin` authentication database. Each has only its same-named custom
  role with the exact grants below. None of the custom roles inherits
  another role.
- [x] **Current secret versions.** Each matching secret has one version
  labeled `AWSCURRENT` only. The `AWSPENDING` labels were removed. AWS
  verification confirmed the matching username and `veritas` database
  in each secret.
- [x] **Relay cleanup.** Stack `fiducia360-production-pilot-documentdb-dba`
  reached `DELETE_COMPLETE` with all ten temporary resources removed.
  Relay `i-03c04000e19e040f1` was terminated, and the temporary database
  ingress and Session Manager endpoints were removed. The cluster,
  permanent pilot endpoint, database ingress, snapshot, and current
  secret versions were verified after cleanup.

| Verified DocumentDB user and custom role | Grants in `veritas` | Current secret version |
| --- | --- | --- |
| `fiducia360_production_pilot_membership_resolver` | `find` on `accounts` and `users` | `fiducia360-docdb-pilot-resolver-20261228-v1` |
| `fiducia360_production_pilot_membership_writer` | `find` on `accounts`. `find`, `insert`, and `update` on `users` and `analystInvitations`. | `fiducia360-docdb-pilot-writer-20261228-v1` |
| `fiducia360_production_pilot_account_provisioner` | `find` and `insert` on `accounts` | `fiducia360-docdb-pilot-provisioner-20261228-v1` |

[Verified secret versions and runtime bindings](production-pilot-proposal.md#approved-production-membership-secret-layout) ·
[Relay and cleanup details](production-pilot-proposal.md#approved-documentdb-provisioning-plan)

### Production pilot runtime IAM verification

- [x] **CloudFormation deployment.** Change set
  `pilot-documentdb-runtime-review-20261228t044600-v2` reached `EXECUTE_COMPLETE`
  on December 28, 2026 UTC. Stack `fiducia360-production-pilot-documentdb-runtime`
  reached `CREATE_COMPLETE` in account `788082721267`, region `us-east-1`,
  with exactly three IAM role additions. Existing production services were
  unchanged.
- [x] **Exact secret bindings.** AWS verified each Lambda trust policy, its
  single inline policy, and the stack outputs. Each role permits
  `secretsmanager:GetSecretValue` on its exact secret ARN only through
  `vpce-018e746480afdacdc`. The live endpoint policy matches all three
  role and secret pairs. Each secret still has one `AWSCURRENT` version.

| Deployed IAM role | Verified Secrets Manager ARN |
| --- | --- |
| `fiducia360-prod-pilot-membership-resolver` | `arn:aws:secretsmanager:us-east-1:788082721267:secret:fiducia360/production/pilot-membership/resolver-oSWAFB` |
| `fiducia360-prod-pilot-membership-writer` | `arn:aws:secretsmanager:us-east-1:788082721267:secret:fiducia360/production/pilot-membership/writer-ZZX9XG` |
| `fiducia360-prod-pilot-account-provisioner` | `arn:aws:secretsmanager:us-east-1:788082721267:secret:fiducia360/production/pilot-membership/provisioner-vdb5nM` |

[CloudFormation runtime IAM stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-documentdb-runtime%2F9a633d00-0279-11f2-bece-0e2867536a1b) ·
[Full role ARNs, environment variables, and secret versions](production-pilot-proposal.md#approved-production-membership-secret-layout)

### Production pilot Lambda authentication verification

- [x] **CloudFormation deployment.** Change set
  `pilot-documentdb-functions-review-20261228t050503` reached `EXECUTE_COMPLETE`
  on December 28, 2026 UTC. Stack `fiducia360-production-pilot-documentdb-functions`
  reached `CREATE_COMPLETE` with three private Lambdas and three CloudWatch
  log groups. AWS verified the deployed code checksum, IAM roles, secret
  bindings, and private network settings. Existing production services were
  unchanged.
- [x] **Private TLS and DocumentDB authentication.** All three functions
  negotiated TLS 1.3, verified the database certificate and hostname, and
  rejected an untrusted CA. Each authenticated through `admin` and ran
  the expected collection read checks in `veritas`.
- [x] **Secret and collection access.** Each function read only its assigned
  `AWSCURRENT` secret through `vpce-018e746480afdacdc`. The two other
  pilot secrets were denied, as were the out-of-scope collection reads below.

| Pilot Lambda | Verified `AWSCURRENT` version | Reads allowed in `veritas` | Reads denied in `veritas` |
| --- | --- | --- | --- |
| `fiducia360-prod-pilot-membership-resolver` | `fiducia360-docdb-pilot-resolver-20261228-v1` | `accounts`, `users` | `analystInvitations` |
| `fiducia360-prod-pilot-membership-writer` | `fiducia360-docdb-pilot-writer-20261228-v1` | `accounts`, `users`, `analystInvitations` | `fiducia360PilotAuthenticationCheck` |
| `fiducia360-prod-pilot-account-provisioner` | `fiducia360-docdb-pilot-provisioner-20261228-v1` | `accounts` | `users`, `analystInvitations` |

[CloudFormation pilot Lambda stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-documentdb-functions%2F483bb720-027c-11f2-a34d-0ee21cd397ed) ·
[Pilot proposal verification results](production-pilot-proposal.md#production-pilot-lambda-authentication-verification)

### Pre-release DocumentDB write and account isolation rehearsal

- [x] **DocumentDB writes and permissions.** Harbor A and Cedar B passed
  `f360-dbverify-20261228-01` on the isolated DocumentDB 8.0 cluster.
  The provisioner created both accounts. The writer created and updated
  users and invitations and updated, revoked, and restored analyst grants.
  All 26 expected database permission denials passed under the approved
  collection grants.
- [x] **Account isolation.** All 85 application checks passed, including
  admin and analyst signup, revoked sessions, scoped account switching,
  read-only restrictions, and cross-account denials for team, group, claim,
  file URL, and contract requests. The application used the synthetic inbox
  and fixture storage adapters.
- [x] **Cleanup.** Removed two accounts, five users, and four invitations.
  An independent invocation found zero remaining test collections or
  principals. The temporary CloudFormation stack reached `DELETE_COMPLETE`.
  Its Lambda, IAM role, log group, and three code object versions were removed.

[Pre-release rehearsal details](production-pilot-proposal.md#pre-release-documentdb-write-and-account-isolation-rehearsal)

### Production DocumentDB schema preflight

- [x] **Read-only DBA preflight.** Calvin verified the intended production
  primary, authenticated DBA access, all three exact pilot grants, fixture
  cleanup privileges, and the unique `users.email` index.
- [x] **Invitations schema and fixture collisions.** The final Compass
  preflight verified `veritas.analystInvitations` and its ascending
  `accountId_1` index. All required collections were present. Account IDs,
  client IDs, user emails, and invitation keys had zero collisions. Every
  preflight check returned a result.
[Verified production schema](production-pilot-proposal.md#production-documentdb-schema-preflight)

### Production DocumentDB write and account isolation rehearsal

Verified December 28, 2026 UTC for Harbor A and Cedar B on the private
production candidate, run `f360-dbverify-20261228-01`.

- [x] **Scoped writes and database permissions.** On production DocumentDB
  5.0, verified account creation, first-admin and analyst signup, and
  analyst role changes, revocation, and restoration. All 26 expected
  database permission denials passed. The final audit found 2 accounts,
  5 users, 4 accepted invitations, and 0 probe rows.
- [x] **Account isolation.** The live resolver returned only each account's
  own administrator and analyst and rejected mismatched user IDs in both
  directions. The application checks exercised scope for teams, Employer
  Groups, claims, file URLs, and contracts using fixture adapters. The
  runner stopped at shared-user setup because it omitted the test password.
  The shared-user write and sign-in passed through the private Lambdas on
  follow-up. The five remaining application checks passed using that live
  profile in the isolated harness, with Harbor A operator and Cedar B
  read-only permissions.
- [x] **Exact-key cleanup.** The temporary candidate stack reached
  `DELETE_COMPLETE`. After explicit cleanup approval, Compass deleted the
  11 reviewed records. An independent read-only check at 19:24:37 UTC found
  zero fixture accounts, users, invitations, or probe rows. Existing
  production services were unchanged.

The private rehearsal used a simulated inbox and fixture workspace and claims
adapters. The follow-up hosted review exercised live workspace and document
bindings.
[Private run scope and results](production-pilot-proposal.md#production-documentdb-write-and-account-isolation-rehearsal)

### Hosted Harbor A and Cedar B Chrome isolation and cleanup

Verified December 28, 2026 UTC on the temporary same-origin hosted review,
run `f360-hosted-20261228-01`.

- [x] **Account and role isolation.** The live API verified staff provisioning,
  four admin and analyst signup redemptions through the operator-only test
  inbox, scoped role changes, revocation and restoration, and foreign-account
  denials. Chrome showed each admin only their own roster and each analyst
  their own group, linked claim, and document. Both Chrome downloads matched
  the supplied fixture checksums.
- [x] **Switching and access without an account.** Chrome verified Harbor
  operator permissions, Cedar read-only permissions, and the switch back to
  Harbor. A user without an account could open Contract Portal from the menu
  and a direct link. Contract data requests for that session returned HTTP
  `403`.
- [x] **Zero-fixture cleanup.** The temporary stack reached `DELETE_COMPLETE`.
  After removing eight workspace rows and two document object versions,
  independent checks found zero DynamoDB rows, S3 versions, or delete
  markers for either account. Compass removed two accounts, five users,
  and four invitations. An independent read at 21:15:27 UTC confirmed zero
  fixture and probe records in DocumentDB.
- [x] **Contract table rendering on the revised hosted bundle.** The
  original hosted response omitted `appliesTo`, which broke table rendering.
  The revised bundle passed the
  [hosted Chrome retest](#hosted-contract-portal-retest-and-cleanup) for both
  accounts.

The review used synthetic claims and contracts and a simulated inbox. See
the release blockers for the final artifact, live mail, and claims workflow.
[Hosted run scope and results](production-pilot-proposal.md#hosted-harbor-a-and-cedar-b-chrome-isolation-and-cleanup)

### Contract Portal fixture fix and local Chrome retest

- [x] **Revised fixture response.** The hosted bundle now includes
  `appliesTo: MEMBER` for Harbor A and `appliesTo: PROVIDER` for Cedar B,
  along with the canonical contract ID and rate fields. All five candidate
  regression tests passed.
- [x] **Chrome on the isolated local host.** Harbor A rendered one Member
  row and Cedar B rendered one Provider row. Neither account saw the other's
  row, and direct requests for the foreign contract returned HTTP `404` in
  both directions. Neither table reported a browser error.

[Revised bundle and local retest](production-pilot-proposal.md#contract-portal-fixture-fix-and-local-chrome-retest)

### Hosted Contract Portal retest and cleanup

Verified December 28, 2026 UTC using change set
`hosted-contract-compass-20261228t221532` and the pinned
`candidate-applies-to.zip` bundle.

- [x] **Hosted Chrome rendering and account isolation.** Harbor A saw one
  Member contract at $125.05. Cedar B saw one Provider contract at 165% of
  billed charges. Each own-contract request returned HTTP `200`. The other
  account's row was absent, and direct requests for it returned HTTP `404`
  in both directions. Neither analyst saw rate-editing controls, and neither
  page reported an error.
- [x] **Zero-fixture cleanup.** The existing MongoDB Compass session on the
  approved primary removed the exact two synthetic accounts, four users,
  and four invitations. An independent Compass read verified zero fixture
  and probe records. Both scoped workspace partitions and document prefixes
  had zero DynamoDB rows, S3 object versions, or delete markers.
  CloudFormation confirmed all 16 temporary resources were deleted.

The review used synthetic contracts and the temporary test inbox. Recheck
the production-configured contract response and rate permissions on the
final release artifact.
[Hosted run and cleanup details](production-pilot-proposal.md#hosted-contract-portal-retest-and-cleanup)

### Production Contract Portal storage and IAM

Verified December 29, 2026 at 02:27 UTC after executing
`contract-portal-storage-review-20261229t021634z`. CloudFormation confirmed all seven
resources reached `CREATE_COMPLETE`.

- [x] **Contract registry and change history.**
  `fiducia360-production-contract-portal-registry` and
  `fiducia360-production-contract-portal-history` are active.
  Both tables use `alias/aws/dynamodb` for encryption at rest and have
  35-day PITR and deletion protection enabled.
- [x] **Four account-scoped roles.** AWS verified the reader and writer
  roles for `f360-pilot-a` and `f360-pilot-b`, including exact
  trust and permissions on the registry partition and history key prefix.
  The writer policies permit rate changes and history inserts only inside
  a transaction.
- [x] **Runtime policy.** IAM verified `PortalAssumeRolePolicy` was
  unattached at storage provisioning. The [runtime deployment](#verified-paused-production-contract-portal-runtime)
  verified its sole attachment to `fiducia360-production-portal-runtime`.

[CloudFormation stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-contract-portal%2F4b396be0-032e-11f2-b944-0efff11cdf1b) · [Verified schemas, role ARNs, and policy](production-pilot-proposal.md#production-contract-portal-storage-and-iam)

### Pre-release Contract Portal scoped runtime

Verified December 29, 2026 at 03:06 UTC in the isolated
`fiducia360-pre-release-contract-scope` stack with synthetic Harbor A
and Cedar B accounts.

- [x] **Scoped runtime.** The portal used the isolated registry and history
  tables and assumed an account-specific reader or writer role according
  to the authenticated account and operation. AWS verified all four role
  policies. The base runtime role had no direct contract-table access.
- [x] **Admin rate changes.** Both admins created, edited, and deactivated
  their own contracts. Harbor A changed its Member rate from $125.05 to $130.25.
  Cedar B changed its Provider rate from 165% to 170.5% of billed charges.
- [x] **Analyst permissions and account isolation.** Both analysts could
  view their own contract and history. Create, edit, and deactivate returned
  HTTP `403`. Peer contract and history reads and peer admin writes returned
  HTTP `404` in both directions. Unauthorized account switching returned
  HTTP `403`.
- [x] **Change history.** Chrome displayed the account’s history. DynamoDB
  verified three revisions per contract with the correct actor, UTC
  timestamp, and before-and-after rate values. Denied writes added zero
  revisions.
- [x] **Regression tests.** All 43 middleware tests passed. Chrome
  completed 28 same-origin API requests with zero page errors.

The pre-release contracts are inactive. The production table metadata
matched the baseline and the production policy was unattached at the end
of that pre-release run.

[Isolated pre-release CloudFormation stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-pre-release-contract-scope%2F0d89bce0-0334-11f2-b4df-0affecfb5f95) · [Hosted pre-release results](production-pilot-proposal.md#pre-release-contract-portal-scoped-runtime)

### Verified paused production Contract Portal runtime

Verified December 29, 2026 at 03:34 UTC after executing
`contract-portal-runtime-review-20261229t032618z`.

- [x] **Lambda checksum.** `fiducia360-production-contract-runtime-web` matches the
  approved ZIP SHA-256 `e7e4d6bf9e0bcda9db8363c0c1d3810bef2ba629f8cd3d0771538650559c9329`.
- [x] **Table and role bindings.** `CONTRACT_TABLE` and
  `CONTRACT_HISTORY_TABLE` reference the production registry and
  change-history tables. The Lambda environment matches all four approved
  reader and writer ARNs for `f360-pilot-a` and `f360-pilot-b`.
- [x] **Managed policy attachment.** `PortalAssumeRolePolicy` has one
  attachment, to `fiducia360-production-portal-runtime`.
- [x] **Initial invocation state.** Reserved concurrency was `0`, and AWS
  found no URL, invocation policy, or event source mapping at this stage.

The [live pilot](#production-pilot-signup-verification) serves accountless
users. The [production rehearsal](#production-contract-portal-rehearsal)
later verified account-scoped reads and rate changes before restoring the
accountless configuration.

[Production runtime CloudFormation stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-contract-runtime%2Fa0f67e20-0337-11f2-ad19-0affcf19a597) · [Lambda, table, and IAM bindings](production-pilot-proposal.md#verified-paused-production-contract-portal-runtime)

### Published production membership resolver

Verified December 29, 2026 at 03:54 UTC after CloudFormation executed
`membership-resolver-review-20261229t034859z` and reached `UPDATE_COMPLETE`.

- [x] **Published version.** `arn:aws:lambda:us-east-1:788082721267:function:fiducia360-prod-pilot-membership-resolver:1`.
- [x] **Checksum.** AWS `CodeSha256` matched the approved package's base64
  SHA-256 `GADD5s8bnayUucm3lKVBIpYw+Gfy4eV9ulxkI98tQJk=`.
- [x] **Secret binding.** The resolver role reads only
  `arn:aws:secretsmanager:us-east-1:788082721267:secret:fiducia360/production/pilot-membership/resolver-oSWAFB`
  through the private endpoint `vpce-018e746480afdacdc`. `AWSCURRENT`
  points to `fiducia360-docdb-pilot-resolver-20261228-v1`.
- [x] **Private TLS read.** Version `1` queried `veritas.users` on
  `docdb-2025-07-17-18-51-07` over certificate-validated TLS. An unallocated
  synthetic identity returned an empty lookup and an unmapped account
  returned an empty team roster. The checks made zero DocumentDB writes.
- [x] **Existing services at publication.** The membership writer and
  account provisioner kept their existing revisions during this change.
- [x] **Pilot routing.** The live same-origin pilot invokes the qualified
  resolver version `1`. Accountless sign-in passed in Chrome.
  [Signup and routing results](#production-pilot-signup-verification)

[Resolver CloudFormation change set](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/changesets/changes?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-documentdb-functions%2F483bb720-027c-11f2-a34d-0ee21cd397ed&changeSetId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3AchangeSet%2Fmembership-resolver-review-20261229t034859z%2Fbcf2d41d-7c56-4917-be91-a859ce004b41) · [Resolver bindings](production-pilot-proposal.md#published-production-membership-resolver)

### Production pilot signup verification

Verified December 29, 2026 on [pilot.fiducia360.io](https://pilot.fiducia360.io).

- [x] **Deployment.** CloudFormation completed `pilot-signup-writer-review-20261229t131529z`
  first and published `fiducia360-prod-pilot-membership-writer:1`. Its
  checksum, private DocumentDB TLS read, scoped secret binding, and the
  unique `veritas.users.email_1` index were verified. CloudFormation then
  completed `pilot-signup-portal-review-20261229t131529z` and routed the pilot to
  `fiducia360-production-contract-runtime-web:2`. The legacy API and
  Amplify deployment stayed in service with their existing configuration.
- [x] **Delivery and redemption.** Anonymous signup returned `202` without
  a session and created an inactive, accountless `contract-portal` profile.
  Sign-in returned `401` before verification. The email from
  `invitations@notify.fiducia360.io` reached the controlled SES inbox.
  Chrome redeemed the verification link. Replay returned `400`, and a
  duplicate signup produced no second email or session.
- [x] **Contract Portal-only access.** The verified profile signed in and
  opened Contract Portal from its direct link. Chrome showed only that
  feature link and denied the Analytics direct link. The API denied
  organization contract reads and writes, Analytics, and Price Lookup.
  The synthetic profile remains for audit. Local test credentials were removed.

The production account map is empty. Contract writes and claims intake
remain disabled. These results cover self-service profile signup and
accountless access. The [production Contract Portal rehearsal](#production-contract-portal-rehearsal)
verified the two-account rate and isolation checks. Scoped customer
invitations and final release verification remain open.

[Writer publication](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/changesets/changes?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-documentdb-functions%2F483bb720-027c-11f2-a34d-0ee21cd397ed&changeSetId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3AchangeSet%2Fpilot-signup-writer-review-20261229t131529z%2Fb9161e0e-8f1d-48b1-8775-cc31ca792093) · [Portal deployment](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/changesets/changes?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-contract-runtime%2Fa0f67e20-0337-11f2-ad19-0affcf19a597&changeSetId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3AchangeSet%2Fpilot-signup-portal-review-20261229t131529z%2F668e4a2e-9b4c-4231-9244-24b38f03bb19) · [Published bindings and results](production-pilot-proposal.md#deployed-production-pilot-signup)

### Production Contract Portal rehearsal

Verified December 29, 2026 on [pilot.fiducia360.io](https://pilot.fiducia360.io)
using the two approved synthetic accounts.

- [x] **Resolver and portal versions.** Published and verified membership
  resolver version `2` over private DocumentDB TLS before routing the pilot
  to portal version `3`. All four users resolved to their expected single
  account and operator or reader role.
- [x] **Chrome rate permissions and account isolation.** Harbor A
  (`f360-pilot-a`) rendered a Member contract from the `appliesTo` field. Its administrator
  edited $125.05 to $130.25. Cedar B (`f360-pilot-b`) rendered a Provider
  contract. Its administrator edited 165% to 170.50% of billed charges. Each
  administrator and analyst saw only their own account's contract. Both
  analysts could view history and had no rate mutation controls.
- [x] **API permissions and change history.** Administrator create and
  deactivate requests succeeded for each account. Analyst mutations and
  foreign account switches returned `403`. Foreign contract and history
  reads and foreign administrator mutations returned `404`. Stale edits
  returned `409`. Cedar's slower API retry passed after an initial `429`.
  DynamoDB and Chrome showed three events per contract, with the expected
  actor, UTC timestamp, and before-and-after values. All 24 data rows from
  the two browser-generated CSVs matched DynamoDB.
- [x] **Restored pilot baseline.** The same-origin integration returned to
  portal version `2` with resolver version `1` and signup writer version
  `1`. The account map is empty and contract writes and claims intake are
  disabled. Contract Portal and signup returned `200`. The legacy API
  target stayed healthy, and Amplify `dev` remained on job `5`.
- [x] **Approved fixture removal.** Deleted two accounts and four users
  in DocumentDB and two registry items and six history items in DynamoDB.
  Post-delete queries confirmed zero of the 14 Harbor and Cedar fixtures
  remained. The separately tracked accountless signup smoke profile is
  outside this fixture set.

[Activation, restoration, and cleanup details](production-pilot-proposal.md#production-contract-portal-rehearsal) ·
[Portal version 2 restoration](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/changesets/changes?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-contract-runtime%2Fa0f67e20-0337-11f2-ad19-0affcf19a597&changeSetId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3AchangeSet%2Fpilot-contract-activation-restore-v2%2F4b7e4a2b-17c2-4d92-bd3c-4bb46e455a35)

### Portal v2 accountless go-live smoke test

Passed on December 29, 2026 at 17:41 UTC on the approved launch hostname
[pilot.fiducia360.io](https://pilot.fiducia360.io).

- [x] **Signup and verification.** Anonymous signup returned `202` with no
  session. Sign-in before redemption returned `401`. The controlled inbox
  received the verification email from the configured SES sender. Chrome
  redeemed the delivered link and cleared its fragment. Reuse returned `400`.
- [x] **Accountless Contract Portal access.** The user signed in with only
  the `contract-portal` role. Chrome showed Contract Portal from the menu and
  direct link, denied Analytics and Employer Groups direct links, and showed
  no account selector or rate controls. The API returned zero accounts and
  `403` for contract data and history, contract creation, account switching,
  claims, Analytics, and Price Lookup.
- [x] **Existing route and launch settings.** Portal version `2` served the
  same-origin route throughout. The candidate review verified the archive
  checksums, resolver version `1` over private TLS, signup writer version
  `1`, and all 25 scoped IAM simulations. The account map was empty, writes
  and intake were disabled, and the legacy API stayed healthy.
- [x] **Test closeout.** The synthetic user signed out. Its accountless
  profile remains for audit, and local working credentials were removed.

[Portal v2 smoke test details](production-pilot-proposal.md#portal-v2-accountless-go-live-smoke-test)

### Verified zero-user candidate rebuild

Verified December 29, 2026 from clean GitHub checkouts of
`fiducia360-redesign`. See the [build procedure](#rebuild-the-zero-user-candidate).

[Frontend `4a66f7684c03d0cffbbb047ed606e7137842f01b`](https://github.com/cericVeritas/veritas-dashboard/commit/4a66f7684c03d0cffbbb047ed606e7137842f01b) ·
[API `0466c3113347feb3c5cc44d60d0ee0caf2c7188d`](https://github.com/cericVeritas/veritas-dashboard-api/commit/0466c3113347feb3c5cc44d60d0ee0caf2c7188d)

- [x] **Repeatable local build.** Two complete builds generated the same
  SHA-256 for each ZIP using Node.js `22.24.0`, pnpm
  `10.11.0`, npm `10.9.2`, and PowerShell `7.7.0`.
  The archived production v2 main JavaScript and the rebuilt main script
  matched byte for byte.
- [x] **Tests.** 39 frontend, 55 middleware, and 5 packaged signup tests
  passed. The unpacked candidate passed same-origin routing and accountless
  permissions checks with mocked AWS services.
- [x] **Production baseline.** The rebuild ran locally. The production
  pilot remained on portal version `2`, Amplify `dev` stayed on job `5`,
  and the legacy API stayed healthy.

| Rebuilt archive | SHA-256 |
| --- | --- |
| `fiducia360-portal.zip` | `1a594fa0765dc03f4095d84c3407119f5f11fb58da06082614959249a065512e` |
| `fiducia360-membership-resolver.zip` | `74fe6d1249a8a0012dc8891f1aa6eded58a0a09c99ed43a5e317533ffc784ac5` |
| `fiducia360-signup-writer.zip` | `5d0ee1d7024e2d11e766f387167d9269f17de17dc5acec085a4aa1e727da5d6d` |

Keep these rebuilt ZIP checksums with the candidate manifest. The active
Lambda versions and rollback packages are tracked under their existing
digests. [Pilot proposal](production-pilot-proposal.md#pinned-zero-user-candidate-rebuild)

### Isolated pre-release zero-user deployment and rollback

Passed on December 29, 2026 using the pinned zero-user packages behind the
dedicated pre-release API. The adapter used the private pre-release
DocumentDB cluster and a controlled SES inbox.

- [x] **Deploy pinned v2 and verify signup.** Anonymous signup returned
  `202` without a session. Pre-verification sign-in returned `401`.
  The delivered email link redeemed with `200`, and reuse returned `400`.
- [x] **Verify accountless access.** Chrome showed only Contract Portal in
  feature navigation and allowed its direct link. The profile had zero
  accounts and no organization. The API returned `403` for contract reads,
  rate writes, and Analytics. Chrome showed no account selector or rate controls.
- [x] **Restore portal v1.** CloudFormation reached `UPDATE_COMPLETE`.
  The API Gateway integration, Lambda checksum, and served revision matched
  the original v1 baseline. Signup returned to `401`. The existing
  accountless session and fresh sign-in both worked after rollback. The
  v2 version was retained and its gateway invoke permission was removed.
- [x] **Close the rehearsal.** Disabled the synthetic profile and confirmed
  its session returned `401`. Production stayed on portal v2, Amplify
  `dev` remained on job `5`, and the legacy API target stayed healthy.

[Isolated rehearsal stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-pre-release-zero-user-rehearsal%2F9e6447d0-03b6-11f2-8203-12ffd9e9334d) ·
[Rehearsal detail](production-pilot-proposal.md#isolated-pre-release-zero-user-deployment-and-rollback)

### December 29 zero-user production preflight

Calvin Eric approved the 3:00 p.m. ET start on December 29, 2026, named
himself release owner and rollback operator, and approved reuse of the
controlled inbox. The review retained the 3:00–4:30 p.m. ET window
(20:00–21:30 UTC), with the last 30 minutes reserved for recovery.

- [x] **Pinned route and artifact.** At 20:00:09 UTC, preflight began
  against `pilot.fiducia360.io`. The route still pointed to portal v2
  and the served JavaScript matched its archive. Public portal, signup,
  verify-email, and Contract Portal pages returned `200`. The signed-out
  contracts API returned JSON `401`.
- [x] **Account map and permissions.** The portal and resolver maps were
  empty. Rate writes and claims intake were disabled. The portal still
  used resolver v1, signup writer v1, and the reviewed signing-secret binding.
- [x] **Production rollback target.** Portal v1 was active, its checksum
  matched the versioned archive, and API Gateway could invoke it on the
  exact route. A switch to v1 would pause signup and email-link redemption.
- [x] **Controlled inbox and existing services.** The SES sender and
  production sending access were enabled, the receipt rule was active,
  and the previous verification email receipt was present. The legacy API
  target was healthy and Amplify `dev` remained on job `5`.

Production was unchanged. No signup, email send, or production rollback
was performed in this preflight. See the later
[accountless pilot go-live decision](#production-accountless-pilot-go-live).

[Production routing stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-contract-runtime%2Fa0f67e20-0337-11f2-ad19-0affcf19a597) · [Pilot proposal](production-pilot-proposal.md#december-29-zero-user-production-preflight)

### December 29 hosted membership, workspace, and recovery review

- [x] **Accountless production surface.** Portal v2 and resolver v1 retained
  empty account maps. The live resolver ran a synthetic lookup over private
  DocumentDB TLS and returned no record. Contract Portal returned `200`
  and signed-out account, Employer Groups, and Team Members APIs returned
  JSON `401`. The prior controlled v2 smoke verified accountless access.
- [x] **Live workspace permissions inspected.** Portal v2 names the
  approved workspace table and bucket. The deployed IAM identity policies
  lack workspace access. Exact simulations denied table get, query, and put,
  S3 get and put on both pilot prefixes, and KMS generate-data-key and
  decrypt. The live staff provisioner is unbound. Team invitations and role
  changes are disabled, and public signup remains wired to the v1 writer.
- [x] **Recovery inputs inspected.** DynamoDB PITR is enabled for 35 days.
  DocumentDB has 1-day automated retention and an available encrypted
  manual snapshot. S3 is private, encrypted, and versioned. No lifecycle,
  replication, Object Lock, or AWS Backup recovery point was found for the
  document bucket in `us-east-1`. The document KMS key is active with
  rotation enabled. AWS denied `kms:ListGrants`, so the grant inventory
  remains unverified.

The [December 28 hosted rehearsal](#hosted-harbor-a-and-cedar-b-chrome-isolation-and-cleanup)
verified two synthetic accounts using a separate build and scoped grants.
Final hosted workspace permissions remain open. The
[later isolated recovery rehearsal](#december-29-harbor-and-cedar-isolated-recovery-rehearsal) verified coordinated
recovery of membership, workspace records, and linked documents.

[Production findings](production-pilot-proposal.md#december-29-hosted-membership-workspace-and-recovery-review)

### December 29 Harbor and Cedar isolated recovery rehearsal

Run `f360-recovery-261229203614` used isolated resources and synthetic
Harbor and Cedar accounts. Calvin Eric approved the backup plan and owns
the document KMS key and recovery decisions.

- [x] **Retention and backup coverage approved.** DocumentDB has a 14-day
  native PITR target, DynamoDB keeps 35-day native PITR, and versioned S3
  has a 35-day continuous backup target. The plan calls for 90-day daily
  recovery points for all three stores, 90-day S3 noncurrent version
  retention, and automatic expiry disabled for current S3 objects.
- [x] **Point-in-time and snapshot restores passed for both pilots.**
  Each path restored 2 accounts, 7 users, 4 invitations, 6 workspace
  rows, and 3 document versions. Both group-to-document links and the
  current and prior document hashes matched. Cedar's document came
  back after permanent deletion of the source version.
- [x] **Restored permissions verified.** The isolated app handlers allowed
  admin edits and analyst reads and returned `403` for analyst edits and
  cross-account document access. Account switching and revoked-access
  denial passed. Point-in-time recovery verification finished 8 minutes
  12 seconds after the simulated fault.
- [x] **Cleanup verified.** Both stacks reached `DELETE_COMPLETE`.
  Ten document versions and delete markers were removed. The rehearsal
  stores, backup vault, recovery points, workers, and network interfaces
  were removed. The three temporary KMS keys are disabled and scheduled
  for deletion on January 5, 2027.

During the rehearsal, production portal v2 retained empty account
mappings and disabled rate writes and intake. DocumentDB retained its
one-day automated backup setting until the
[production backup deployment](#december-30-production-backup-verification).

[Approved policy and restore evidence](production-pilot-proposal.md#december-29-harbor-and-cedar-isolated-recovery-rehearsal)

### December 30 production backup verification

- [x] **Production backup configuration deployed.** DocumentDB has 14 days
  of native PITR. DynamoDB retains 35 days of native PITR. S3 retains
  noncurrent versions for 90 days and has a 35-day continuous backup rule.
  The scoped backup and restore role policies and KMS key policies
  matched the approved configuration. CloudTrail confirmed the vault grant.
- [x] **S3 snapshot verified.** The approved metrics permission update
  allowed job `320823b4-d478-4fd0-be82-7ed214badc0c` to complete at
  04:45:13 UTC on December 30, 2026. The recovery point uses the vault's
  customer-managed KMS key, expires March 30, 2027 under the 90-day policy,
  and has restore metadata.
- [x] **Database snapshots verified.** The first DocumentDB and DynamoDB
  recovery points completed with encryption and 90-day retention.
  DocumentDB uses the expected source key.
- [x] **DynamoDB on-demand copy verified.** Copy job
  `32d8f66c-f2dc-4d2e-8ec4-879273ba9d63` completed at 20:33:40 UTC on
  December 30, 2026. Recovery point `de4669ad-0466-4e16-96d5-6bbebaf0617f`
  in `fiducia360-production-pilot-dynamodb-copies` uses the approved
  customer-managed KMS key `3584b076-3d5a-4733-b231-8fb982ca7f14`. AWS
  Backup reports 90-day retention and expiry on March 30, 2027 at 20:25 UTC.
- [x] **S3 continuous recovery verified.** The first continuous point
  `continuous:fiducia360-prod-pilot-documents-788082721267-04b55b8d`
  remained available after schedule restoration. At 23:07:49 UTC on
  December 30, 2026, AWS reported a restorable range of 22:12:19–22:52:49 UTC
  on December 30. The encrypted point has 35-day retention.
- [x] **First scheduled DynamoDB copy verified.** Copy job
  `1D7560B2-0C0D-59C1-1B30-58E10051B762` completed at 22:15:03 UTC on
  December 30, 2026. Recovery point `57ed73d4-d1b5-4825-b5ce-166158e32ac4`
  in `fiducia360-production-pilot-dynamodb-copies` reports the approved
  KMS key `3584b076-3d5a-4733-b231-8fb982ca7f14` and 90-day retention.
  Its calculated expiry is March 30, 2027 at 21:32 UTC.
- [x] **Original daily backup schedules restored.** All four early jobs
  completed. CloudFormation returned to the original template and the live
  rules matched the regular UTC starts of 01:00 for S3 continuous, 05:00 for
  the DocumentDB snapshot and DynamoDB snapshot and copy, and 06:00 for
  the S3 daily snapshot. The production portal stayed on version 2.
- [ ] **DynamoDB primary snapshot key.** Both the scheduled and on-demand
  primary snapshots report the AWS-managed table key `alias/aws/dynamodb`.
  Resolve the discrepancy or record approval to use the verified
  customer-managed-key copies as the recovery path.
- [ ] **Scoped production recovery access.** Confirm the document-key
  grant inventory and validate restore-role decryption authority in an
  approved isolated restore. AWS denied direct grant enumeration during
  the production check. Calvin Eric owns recovery decisions.

[Production backup evidence and scope](production-pilot-proposal.md#december-30-production-backup-verification)

### Production accountless pilot go-live

**Live December 31, 2026 at 23:49 UTC.** Calvin Eric approved launch of the
accountless pilot at [pilot.fiducia360.io](https://pilot.fiducia360.io) and
owns the release and rollback decisions. The launch used the existing
same-origin route to portal v2. Self-service signup and email verification
are available. A verified user without a customer account can open
Contract Portal. This section records the v2 launch configuration. The
[redesign authorization rules](#customer-workflow-authorization) govern
how visitors and account members use the revised candidate.

- [x] The public portal, signup, verify-email, and Contract Portal pages
  returned HTTPS `200`. The signed-out contracts API returned JSON `401`.
  The public browser asset and portal v2, resolver v1, and signup writer v1
  checksums matched the reviewed artifacts.
- [x] The account maps were empty, rate writes and claims intake were
  disabled, and the legacy API target was healthy. Portal v1 was active
  with its reviewed checksum and scoped API Gateway invocation permission.
  The previously rehearsed v1 fallback pauses signup and verification.
- [x] Calvin approved deferring production restore and decryption
  verification, production security sign-off, and legacy SMTP credential
  revocation for this accountless pilot only. The underlying checks remain
  open. Customer activation and full-release checks remain pending.

The declaration required no deployment or changes to production routing,
configuration, or data. This preflight used read-only checks and the
prior [controlled signup and redemption evidence](#portal-v2-accountless-go-live-smoke-test).
[Pilot proposal](production-pilot-proposal.md#production-accountless-pilot-launch)

### Customer workflow authorization

Visitor signup verifies the user's email and grants Contract Portal access
without an account membership. Redeeming a valid invitation verifies the
invited address and assigns the user's membership and page roles in the
inviting account. Account members use their active account grants to open
customer workflows. Customer writes require the corresponding page role
and an operator grant in that account. Customer provisioning requires a
designated Fiducia360 staff identity.

The redesign candidate derives customer access from those grants. The
production portal and membership resolver use the approved account map.
Invitation and team changes use the qualified DocumentDB account writer
and the approved SES sender. Staff provisioning uses the separate
qualified provisioner with the approved staff identity and slots. Test
those bindings and the customer data paths before deploying the revised
candidate. The December 31 launch record describes the deployed v2 baseline.

Bind `PRODUCTION_ACCOUNT_MEMBERSHIP_WRITER_ARN` to the reviewed version
of `productionPilotDocumentDb.accountWriter`. For staff provisioning,
bind `PRODUCTION_ACCOUNT_PROVISIONER_ARN` to the reviewed version of
`productionPilotDocumentDb.accountProvisioner` and supply the same
approved staff identity and slot configuration to the participating
functions. Keep the visitor signup writer binding separate.

### Isolated pre-release role and invitation rehearsal

Deployed branch `fiducia360-redesign` to the isolated
`fiducia360-pre-release-role-access-270101` stack. Chrome exercised the
same-origin site with synthetic identities, a controlled SES inbox, and
isolated DocumentDB and DynamoDB. The served frontend revision matched
the pinned commit. The production pilot route still pointed to portal v2
after the rehearsal. [Pre-release portal](https://5p41qhogyd.execute-api.us-east-1.amazonaws.com/login) ·
[Frontend commit](https://github.com/cericVeritas/veritas-dashboard/commit/e1504a391a1dfb8b99a4d6df19af99a89ab7aa29) ·
[API commit](https://github.com/cericVeritas/veritas-dashboard-api/commit/f647ec5f208bd5332e8ee6d90cc66a7bf377b0fd)

| Check | Verified result |
| --- | --- |
| Visitor signup | Public registration prompted for email verification. The visitor redeemed the delivered link, set a password, and signed in without an account. Contract Portal was the only available workflow and showed the membership requirement for negotiated rates and history. A direct link to Employer Groups was denied. |
| Staff provisioning and first admins | The designated staff fixture created Harbor and Cedar and sent each first admin an invitation. Both SES emails arrived in the private pre-release inbox. Both admins redeemed their links and signed in to their respective accounts. |
| Administrator permissions and isolation | Harbor and Cedar each created an employer group. Cedar's admin saw only Cedar's group, and Harbor's analyst saw only Harbor's group. DynamoDB confirmed `Harbor Isolation Group` with 12 covered lives and `Cedar Isolation Group` with 7 in their respective account partitions. |
| Analyst invitation and read-only access | Harbor's admin sent an invitation from Team Members. The analyst redeemed the delivered link and signed in to Harbor. The account selector listed Harbor alone. The analyst could open Harbor's group and had no create, edit, or Team Members controls. A direct link to Customer Onboarding was denied. |

A temporary synthetic staff password appeared in browser tool output.
The local copy was removed, the credential was rotated in isolated
pre-release, and the old password failed authentication. The replacement
authenticated successfully. The synthetic workspaces remain in isolated
pre-release.

The rehearsal covered authentication, invitation delivery and redemption,
and browser permissions for Employer Groups. The subsequent
[private production candidate](#private-production-role-based-access-candidate) verified the published bindings
and read-only access. The write rehearsal and final customer data checks
remain open.
[Pilot proposal](production-pilot-proposal.md#isolated-pre-release-role-and-invitation-rehearsal) ·
[Remaining gates](#release-blockers)

### Private production role-based access candidate

CloudFormation executed `production-role-access-review-7f383815` and
`fiducia360-production-pilot-documentdb-functions` reached `UPDATE_COMPLETE`.
The membership resolver is v3, account writer v2, staff provisioner v1,
and private review portal v1. All four are active and match the approved
`CodeSha256` of `fzg4FfZn/ENbnAlZJfMjmeVG+P9WR024WAtrtcM+4u0=`.
[CloudFormation change set](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/changesets/changes?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-documentdb-functions%2F483bb720-027c-11f2-a34d-0ee21cd397ed&changeSetId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3AchangeSet%2Fproduction-role-access-review-7f383815%2F8d1bfd5d-46f9-4567-a32d-c5a517c5632f) ·
[Qualified Lambda bindings](production-pilot-proposal.md#private-production-role-based-access-candidate)

- [x] **Private TLS and worker permissions.** The numbered workers used
  the approved private network, runtime security group, and Secrets Manager
  endpoint. The probes exercised DocumentDB queries through TLS clients that
  validate the server certificate. The resolver's fixture lookup and team
  query returned no records. The writer denied an unauthorized operation
  after a mapped account read. The provisioner listed the two reserved
  slots and denied an unauthorized identity. Each worker's deployed IAM
  policy limits secret access to its own ARN through the private endpoint.
- [x] **Scoped portal permissions.** The deployed IAM policy limits calls
  to the numbered workers and visitor signup writer v1. It grants access
  to the separate review signing key, two DynamoDB partition keys, two S3
  prefixes, and the document KMS key through S3. SES allows the verified
  sender and four controlled recipients. The portal served the pinned
  frontend by IAM invocation and denied signed-out workspace access.
- [x] **Public route.** `pilot.fiducia360.io` still maps to portal v2 with
  the previously verified checksum. The root page, signup, and Contract
  Portal returned HTTP `200`, and signed-out `/api/contracts` returned
  `401`.

The production-bound synthetic write, email, and cleanup rehearsal needs an
approved window and operator.
[Remaining release gates](#release-blockers)

### Release blockers

Use synthetic identities, claims, inboxes, and destinations for release
verification. The [accountless pilot](#production-accountless-pilot-go-live)
is live with the recorded deferrals. The open checks below still apply to
their respective features and the full release. Customer onboarding
follows the separate [activation checks](#customer-pilot-activation-checks).

- [x] **Zero-user go-live decision.** Calvin approved the accountless
  scope and its three recorded deferrals. The pinned portal v2 route,
  empty maps, disabled rate writes and intake, and v1 fallback passed
  the launch preflight.
  [Launch decision and results](#production-accountless-pilot-go-live)
- [x] **Private role-based candidate.** Published the four qualified
  Lambda versions and verified private TLS, read-only probes, and the
  workspace and SES policy boundaries. The public pilot still uses v2.
  [Deployment verification](#private-production-role-based-access-candidate)
- [ ] **Controlled write and delivery rehearsal.** Approve the synthetic
  write and cleanup window and name the operator. Check for fixture
  collisions. Verify staff provisioning, SES delivery and invitation expiry
  and replay handling, admin writes, analyst denials, different grants when
  switching accounts, and group and document isolation. Verify zero
  synthetic records after approved cleanup.
  [Pre-release Chrome evidence](#isolated-pre-release-role-and-invitation-rehearsal)
- [ ] **Final public candidate and cutover.** Confirm the production
  staff identity, customer account IDs, client mappings, and mailboxes.
  Verify the final runtime and SES bindings, session revocation and
  restoration, and role-scoped API operations for groups, team records,
  claims, files, contracts, settings, and Analytics. Review the separate
  public routing change set and preserve portal v2 for rollback.
  [Customer pilot activation checks](#customer-pilot-activation-checks)
- [ ] **Production workspace recovery verification.** Confirm scoped restore
  access, document-key grants, and decryption authority. Resolve the primary
  DynamoDB snapshot key discrepancy or record approval of the copy-based
  recovery path. The first scheduled DynamoDB copy and S3 continuous restore
  range were verified. Both isolated restore paths and cleanup passed.
  [Production backup results](#december-30-production-backup-verification) ·
  [Isolated restore results](#december-29-harbor-and-cedar-isolated-recovery-rehearsal)
- [ ] **Historical exposure follow-up.** Calvin Eric owns the review and
  approved retention. Key rotation and session invalidation are complete.
  Verify host journal access, retention, and any exports through a named
  read-only session. Record hold status and the disposition of the
  unencrypted legacy root volume.
  [Verified findings and retention](#production-security-incident-follow-up)
- [ ] **Compass transcript review.** The local transcript and its current
  reader permissions are verified. The connected Business profile shows no
  current shared links. Historical viewers and independently retained
  copies are still unverified. Complete that review before sign-off.
  [Verified findings and retention](#production-security-incident-follow-up)
- [ ] **Production SMTP rotation and cutover approval.** Confirm the monitored
  Reply-To address, internal smoke mailbox, cutover window, deployment
  operator, rollback owner, and Microsoft mailbox administrator. Approve
  the scoped service role and secret, the mail-only hotfix, and the
  mail-disabled rollback. Verify the live service revision through approved
  read-only access and confirm any other mail consumers with the mailbox
  administrator. The last verified production revision and its rollback
  bundle still contain the previous credential.
  [SMTP rotation runbook](production-smtp-rotation.md#decisions-for-approval) ·
  [Verified artifacts and rollback rehearsal](#pre-release-legacy-mail-hotfix-and-rollback)
- [ ] **Previous SMTP credential disablement.** Once the replacement passes
  the approved production canary, have the mailbox administrator rotate or
  revoke the previous credential and record provider-side confirmation.
  Have the security owner assess exposure through repository history and
  retained builds. [Cutover verification](production-smtp-rotation.md#production-cutover-after-approval)
- [ ] **Price Lookup on the production-configured candidate.** The
  pre-release `503` is resolved. Confirm the approved pricing endpoint and
  read-only credential for the production-configured candidate. Verify that
  authenticated CPT and HCPCS searches return facility and non-facility
  rates there before enabling Price Lookup for pilot users.
  [Pre-release Price Lookup verification](#pre-release-price-lookup-verification)
- [ ] **Audit inputs.** Isolated pre-release passed default review and
  explicitly configured denials using synthetic NCCI procedure pairs and a
  synthetic billed-amount threshold. For the production-configured
  candidate, confirm the approved NCCI edit data and default billed-amount
  thresholds. Use synthetic client overrides to verify review and denial
  behavior in private review records and the returned 837.
  [Pre-release 837 audit verification](#pre-release-837-audit-verification)
- [ ] **Upload routing, processing, and delivery on the production-configured
  candidate.** Isolated pre-release passed Professional and Institutional
  pricing, archiving, and HCP reconciliation. Chrome verified Employer
  Groups drops, account-scoped queues in Audit and Reprice, and downloads.
  Repeat the browser and processing checks on the production-configured
  candidate with synthetic client mappings, files, and SFTP and Dropbox
  destinations. Exercise read-only and cross-account API denials and
  representative CSV and custom flat-file formats. Verify original archiving
  and delivery of the returned 837, expected 999, and exception report.
  [Chrome 837 smoke test](#pre-release-chrome-employer-groups-837-smoke-test) ·
  [Isolated 837 processing and delivery](#pre-release-837-pricing-reconciliation-and-delivery) ·
  [Pilot SFTP results](#pre-release-pilot-sftp-verification) ·
  [Legacy flat-file upload evidence](#hosted-chrome-upload-verification)
- [ ] **Full-release deployment and rollback.** The last production hosting
  review recorded manually deployed Amplify `dev` job 5. A read-only follow-up
  returned HTTP 404 on all six redesigned routes on the `dev` hostname.
  The approved pilot hostname serves portal v2. The zero-user rebuild has
  verified source pins and ZIP checksums, and the isolated portal restore
  passed. Record the final workspace and transaction stack configuration, Java
  submissions-list package, claims-engine revision, and workflow definition
  with their checksums. Verify the full rollback bundle and rehearse rollout
  and restore in staging, including direct links, the same-origin API, and
  middleware and membership compatibility.
  [Verified zero-user rebuild](#verified-zero-user-candidate-rebuild) ·
  [Isolated portal rollback](#isolated-pre-release-zero-user-deployment-and-rollback) ·
  [Candidate build evidence](#pilot-candidate-review) ·
  [Java package verification](#pre-release-java-submissions-list-dependency-update) ·
  [Isolated claims workflow verification](#pre-release-837-pricing-reconciliation-and-delivery)

- [ ] **Production security evidence.** Complete the
  [security release checks](#security-release-checks) on the
  production-configured candidate and record the evidence before release.
  The pre-release middleware driver, frontend, and Java submissions-list
  dependency findings are resolved. Both audits of the patched legacy API lockfile are clean.
  MFA and SSO, an attributable audit trail, and full-release recovery
  verification remain open. The isolated workspace restore passed.
  Verify the updated driver, API and frontend lockfiles, Java
  listing package, and supported Node.js runtime on the production-configured
  candidate. Rerun listing, pagination, and account isolation there with
  synthetic client mappings.
  [Pre-release security results](#pre-release-security-check-results) ·
  [Driver upgrade verification](#pre-release-mongodb-driver-upgrade) ·
  [Frontend verification](#pre-release-frontend-dependency-update) ·
  [Java listing verification](#pre-release-java-submissions-list-dependency-update) ·
  [Legacy API verification](#pre-release-legacy-api-dependency-update)

### Customer pilot activation checks

Complete these checks before creating a live customer account, inviting
named users, or connecting that customer's claims routes. The user's
roles and active account grants determine access to customer workflows.

- [ ] **Customer accounts and staff.** Confirm the two TPAs and business
  owners, named administrator and analyst for each account, their work
  mailboxes, any shared user's default account, and Calvin Eric's production
  staff user ID. Create each approved account with an empty workspace.
  [Customer approval table](production-pilot-proposal.md#production-account-configuration-for-approval)
- [ ] **Invitation delivery.** The production sender, DNS, and SES
  production sending access in `us-east-1` are verified. The pilot's
  self-service email reached its controlled inbox. The isolated redesign
  delivered and redeemed both first-admin invitations and Harbor's analyst
  invitation. Verify the production sender and signup origin with controlled
  inboxes, then confirm the named administrator and analyst mailboxes.
  [Latest Chrome evidence](#isolated-pre-release-role-and-invitation-rehearsal) ·
  [SES evidence](#production-ses-identity-and-sending-access) ·
  [Mailbox approvals](production-pilot-proposal.md#user-memberships-and-page-roles)
- [ ] **Customer claims routing.** Confirm the authoritative production
  claims-engine registry, each partner's SFTP endpoint and secret reference,
  configured folder access, and `expect999` setting. Bind each new account
  ID to its approved client ID (`f360-pilot-a` or `f360-pilot-b`). Confirm
  customer-specific input formats and audit settings as applicable. Run
  synthetic 837s through each mapped route before routing live claims.
  [Approved claims routing](production-pilot-proposal.md#approved-pilot-claims-routing) ·
  [Pilot SFTP results](#pre-release-pilot-sftp-verification)
- [ ] **Decommissioning activation is deferred.** The last staging review
  found zero feed mappings across ten client configurations. Before enabling
  the rule for customer claims, confirm the live index and its code, status
  flag, and effective-date fields, then verify full and partial service-date
  overlap outcomes.

### Security release checks

Use the verified [pre-release staff provisioning](#pre-release-staff-provisioning)
and [account-aware Chrome results](#account-aware-pre-release-chrome-evidence)
as regression evidence. Record each candidate check with its environment,
release revision, result, date, owner, and evidence location. Use synthetic
claims and redact credentials, invitation links, and claim contents from
the evidence.

- [ ] **Identity and tenant isolation.** Verify MFA coverage and SSO scope
  for staff, customer administrators, and read-only analysts. Record
  session expiry and reauthentication behavior. Repeat the approved role
  matrix for both accounts, including staff provisioning, single-use
  invitations, revocation, account switching, claims, files, employer groups,
  contracts, settings, Analytics, and team records. Check that the
  production account provisioner and invitation writer use their approved
  distinct privileges.
- [ ] **Claims and data protection.** Map each synthetic account's claims
  client to its test intake, storage, archive, and delivery destinations.
  Confirm encryption at rest and in transit for claim data, output files,
  and backups. Verify the returned 837, expected 999, and exception report
  reach only the assigned account's destination in the synthetic rehearsal.
- [ ] **Audit logging and monitoring.** Verify events for sign-in,
  provisioning, invitation issuance and redemption, role changes,
  authorization denials, and claim or file access. Record actor, account,
  action, outcome, and time. Confirm log redaction, review who can read
  the logs, and record configured production retention and SIEM routing.
  Verify retention against production policy. Confirm any customer-specific
  retention requirements before activating that customer.
- [ ] **Vulnerability management and change control.** Record the scanner,
  coverage, and cadence for the candidate's applicable infrastructure and
  dependencies. Verify how critical-patch deadlines are measured and how
  exceptions are approved. Record the scope and date of the external
  penetration test and link findings to remediation or risk acceptance.
- [ ] **Recovery and incident response.** Confirm backup coverage,
  frequency, and retention for the production claim files, account and
  membership records, and submission data. The isolated workspace rehearsal
  verified membership, linked documents, and per-account access. Verify
  full-release recovery, including claims files and submission data.
  Record the approved incident response and disaster recovery
  plan editions and the pilot's escalation owner.
- [ ] **Runtime dependencies and AI.** Record the service's runtime
  components and third-party data flows. Confirm whether the application
  or its supporting services use AI or machine learning. If they do,
  record provider and model details, customer-data handling, governance
  ownership, and supporting evidence before answering the AI follow-ups.

#### Pre-release security check results

Reviewed December 23, 2026 ET in the isolated `us-east-1` candidate. The
live Lambda code digests matched these baseline artifacts. Later revisions
are recorded in the [driver upgrade](#pre-release-mongodb-driver-upgrade),
[frontend dependency update](#pre-release-frontend-dependency-update),
[Java listing update](#pre-release-java-submissions-list-dependency-update),
and [legacy API dependency update](#pre-release-legacy-api-dependency-update).

| Component | Evidence |
| --- | --- |
| API and membership | Redesign checkout `9bb5471`. Middleware ZIP SHA-256 `20be9506b571e49dba2d9c70a5c28eecad6a1d935c56f18093e3f71ca8667c75` |
| Hosted frontend | Redesign checkout `ba77edd`. Site ZIP SHA-256 `196301335e2d161124e5c16dc4c2a28128ba243a0d413c478a3ea57fa8de55d6` |
| Claims submissions listing | Java 17 package SHA-256 `a88b2b77b19b57f9c4249776443848aee5e797fa9bb255ccb700e6a8923a8f2c` |

**Identity and tenant isolation.** HTTPS direct links for onboarding and
signup loaded, and signed-out requests to the onboarding and accounts APIs
returned `401`. All 75 API tests passed, including session expiry, scoped
grants, invitation redemption, and auth-log redaction. All 36 frontend
tests passed, including protected routes and account workspace views. Express issues
45-minute sessions and rechecks the user's active grants on authenticated
requests. Live Chrome evidence covers first-admin signup, Employer Group
isolation, and staff-only access on the matched middleware artifact. Earlier
pilot evidence covers both accounts' analyst, claims, document, contract,
team, and Analytics permissions. The live IAM roles for the membership
reader, invitation writer, and account provisioner each have their own
Secrets Manager credential. **Open:** MFA and SSO for staff and customer
roles, timed reauthentication in the hosted build, and the full role matrix
on the production-configured candidate.
[First-admin Chrome evidence](#harbor-and-cedar-staff-provisioning-in-chrome) ·
[Account access evidence](#harbor-and-cedar-account-membership)

**Claims and data protection.** Both S3 buckets block public access and
deny non-TLS requests. All five candidate DynamoDB tables use KMS encryption.
DocumentDB storage is encrypted, requires TLS 1.2 or later, and accepts
traffic through private security-group rules. S3 object metadata confirmed
encryption for one seeded 837 and one linked document under each of the
Harbor and Cedar client prefixes. **Open:** verify the approved production
client registry and each client's intake, archive, and delivery destinations.
At the time of this review, intake and outbound delivery were disabled.
The later [hosted Chrome upload verification](#hosted-chrome-upload-verification)
confirmed staging into a private, versioned bucket for the two synthetic
fixture accounts. End-to-end pricing and artifact delivery remain unverified
on the production-configured candidate.

**Audit logging and monitoring.** The gateway log sample contained request
ID, route, and status fields. Six Lambda groups retain logs for 14 days and
the site and gateway groups retain them for 30 days. The eight checked groups
had zero CloudWatch subscription filters. DocumentDB audit logging and
audit-log export were disabled. **Open:** demonstrate business audit events
with actor, account, action, outcome, and time for provisioning, sign-in,
invitation redemption, role changes, denials, and claim and file access.
Confirm log readers, approved retention, and SIEM delivery. The earlier
JWT exposure still requires security-owner sign-off.
[CloudWatch log group fields](https://docs.aws.amazon.com/AmazonCloudWatchLogs/latest/APIReference/API_DescribeLogGroups.html)

**Vulnerability management and change control.** The baseline middleware's
118 dependency entries matched the staging lockfile by version. Its npm
audit flagged `mongodb@6.22.0` at critical severity. The reviewed DocumentDB
connection uses a fixed host with `mongodb://` and TLS. The
[driver upgrade](#pre-release-mongodb-driver-upgrade) resolved the finding
in pre-release. The baseline frontend `pnpm audit --prod` reported
5 critical and 85 high advisories, including build-tool dependencies.
The [frontend dependency update](#pre-release-frontend-dependency-update)
cleared both frontend audits. The legacy API scan before the dependency
update flagged 22 packages. Both audits of the
[patched legacy API lockfile](#pre-release-legacy-api-dependency-update)
returned zero findings. An OSV check of 61 Maven
dependencies embedded in the original listing JAR returned advisories for
seven packages, covering Netty, Jackson, and Parsson. The
[patched listing JAR scan](#pre-release-java-submissions-list-dependency-update)
returned zero findings across 65 Maven runtime coordinates. Amazon Inspector
Lambda package and code scanning were disabled in the checked account and
region. **Open:** verify runtime and build scope on the production-configured
candidate, and provide scanner cadence, patch deadlines, exception ownership,
and the external penetration-test report.
[MongoDB driver advisory](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c) ·
[OSV API](https://google.github.io/osv.dev/api/)

**Recovery and incident response.** DocumentDB had an encrypted automated
snapshot and a one-day point-in-time recovery window. It had one instance
in one availability zone with deletion protection disabled. All five
DynamoDB tables had point-in-time recovery disabled and returned zero
available on-demand or AWS Backup recovery points. The claims file bucket
had versioning unset and returned zero AWS Backup recovery points. The
private inbox bucket had versioning enabled. **Blocked:** the required
end-to-end restore could not run during this review because the candidate
lacked recovery points for submission and workspace records and claim
files. The [later isolated workspace recovery rehearsal](#december-29-harbor-and-cedar-isolated-recovery-rehearsal)
verified membership, workspace records, and documents. Production
backup coverage, claims and submission recovery, incident response and
disaster recovery plans, recovery targets, and the pilot escalation
owner still need evidence.
[DynamoDB point-in-time recovery](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Point-in-time-recovery.html) ·
[DocumentDB backup and restore](https://docs.aws.amazon.com/documentdb/latest/devguide/backup_restore.html)

**Runtime dependencies and AI.** The reviewed paths use React, a Node.js 22
site and Express API, a Java 17 submissions Lambda, DocumentDB, DynamoDB,
S3, Secrets Manager, and SES to a private synthetic inbox. No AI model or
provider call was found in those paths. **Open:** confirm the
production-configured candidate's full third-party data flow and supporting
services with the owners before answering customer AI questions.

Production was unchanged. The release blockers above remain open.

#### Pre-release MongoDB driver upgrade

Verified December 23, 2026 ET in the isolated `us-east-1` candidate. The
middleware upgraded from `mongodb@6.22.0` to `mongodb@7.9.1`. The deployed
ZIP digest matched the tested artifact on Middleware, Analytics, Resolver,
Writer, and Provisioner.

| Evidence | Result |
| --- | --- |
| Middleware ZIP SHA-256 | `1b2272a4462ccbb2143c5dcb2bd3bcf0f0a2c812202b9dbb7f36536e567daca1` |
| Runtime dependency scan | `npm --prefix staging audit --omit=dev` reported zero vulnerabilities. The 118 installed packages in the ZIP matched the scanned lockfile by version. |
| API regression suite | All 75 tests passed. |
| DocumentDB sign-in | Calvin Eric's dedicated pre-release staff login passed on the upgraded resolver and middleware. |

| Synthetic account | Reserved claims-engine client | First-admin result |
| --- | --- | --- |
| Harbor Driver Upgrade TPA | `onboard-harbor-provisioning-mxzdriver` | Email delivered, signup link redeemed, and administrator signed in |
| Cedar Driver Upgrade TPA | `onboard-cedar-provisioning-mxzdriver` | Email delivered, signup link redeemed, and administrator signed in |

- [x] **Emailed signup.** The private pre-release SES inbox received both
  first-admin messages. The hosted API accepted both links once and rejected
  reuse and redemption against the other account.
- [x] **Account isolation.** Each administrator signed in with only their
  own membership and accessed their own employer groups, team roster, and
  submissions list. Requests for the other account's data, account switches
  into that account, and staff onboarding returned `403`.

The temporary verifier was removed. Claims intake stayed disabled.
Production was unchanged. The production-configured candidate still needs
the patched artifact and release verification. The
[remaining release blockers](#release-blockers) include dependency
verification, identity and audit controls, recovery evidence, and the
synthetic claims-routing rehearsal.

#### Pre-release frontend dependency update

Verified December 23, 2026 ET on the isolated `us-east-1` site. Vite
replaced Create React App for builds, and Vitest replaced its Jest runner.
The update upgraded React Router and the API client and resolved the
affected transitive packages. The build used Node.js `22.24.0` and pnpm
`10.11.0`.

| Evidence | Result |
| --- | --- |
| Hosted revision | `fiducia360-pre-release-frontend-dependencies-84796f0a9897` |
| Site ZIP SHA-256 | `c96a7e66984b51df23ae758a4d67ad42f676ef14d83a673f3453d9254db2c475` |
| Frontend audits | `pnpm audit` and `pnpm audit --prod` each reported zero vulnerabilities. |
| Full frontend suite | All 36 tests passed across 9 suites. |

- [x] **Deployment and direct links.** Verified the hosted site revision
  and matched the deployed JavaScript and CSS to the built assets by digest.
  The Customer Onboarding, claims submissions, Employer Groups, and signup
  direct links served the app. A signed-out request to the Customer
  Onboarding API returned `401`.
- [x] **Chrome sign-in and live data.** The signed-out Customer Onboarding
  link opened sign-in. Calvin's pre-release staff login passed through the
  same-origin API. Customer Onboarding showed `Profile created` for both
  Harbor Driver Upgrade TPA and Cedar Driver Upgrade TPA.
  [Hosted Customer Onboarding](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/admin/customer-onboarding)
- [x] **Price Lookup follow-up.** The initial signed-in Chrome request for
  CPT `99213` returned `503` because the isolated middleware lacked the
  pricing connection. Live pricing passed after the
  [pre-release configuration update](#pre-release-price-lookup-verification).

Production was unchanged. The frontend source is recorded in
[redesign commit `d0df1cc`](https://github.com/cericVeritas/veritas-dashboard/commit/d0df1cca8cd0a65bab5769c18060287f0bace10e).
The [release blockers](#release-blockers) cover production dependency and
runtime verification, identity and audit controls, recovery evidence,
and synthetic claims-routing verification.

#### Pre-release Price Lookup verification

Verified December 23, 2026 ET in the isolated `us-east-1`
`fiducia360-pre-release-accounts` stack. The middleware uses the approved
`veritas` OpenSearch HTTPS endpoint and the existing read-only staging
credential from Secrets Manager. The new IAM policy permits the
middleware to retrieve that specific secret. CloudFormation requires the
endpoint and secret reference together.
[Pre-release account stack](fiducia360-pre-release-accounts.yaml)

- [x] **API and Chrome.** The authenticated pricing API returned HTTP
  `200`. One Chrome search for `99213, G0402` displayed the same
  per-unit base rates before markup. Both rates for each code came from the
  CMS physician fee schedule.
  [Hosted Price Lookup](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/lookup)
- [x] **Regression checks.** All 75 API tests passed. The temporary
  verifier was removed.

| Code | Facility rate | Non-facility rate |
| --- | ---: | ---: |
| CPT `99213` | $68.54 | $93.78 |
| HCPCS `G0402` | $137.07 | $172.55 |

Production was unchanged. The [release blockers](#release-blockers)
remain open, including the production-configured pricing check,
synthetic claims routing and delivery, legacy SMTP credential rotation,
MFA and SSO,
audit logging, and recovery evidence.

#### Pre-release Java submissions-list dependency update

Verified December 23, 2026 ET in the isolated `us-east-1`
`fiducia360-pre-release-accounts` stack. The update deployed the Java 17
submissions-list package with SHA-256
`763d82f6795502b236ce5968d46358d0cd40b0e5a38853ee8536ac7aa2b28523`.
CloudFormation updated the listing Lambda code. The deployed digest matched
the scanned JAR, and all 121 application classes matched the prior package
byte for byte.

- [x] **Dependency scan.** Upgraded Netty to `4.1.142.Final`, Jackson core
  and databind to `2.23.1`, and Eclipse Parsson to `1.1.9` with the Jakarta
  JSON API at `2.1.3`. OSV reported zero findings across 65 coordinates from
  the shaded JAR and resolved Maven runtime dependencies. The initial scan
  found advisories in seven packages. [OSV API](https://google.github.io/osv.dev/api/)
- [x] **Regression tests.** All 131 tests passed on the claims-engine source
  build. All 16 listing, pagination, CSV, and transaction-view regressions
  passed against the repackaged application classes with the upgraded dependencies.
- [x] **Live listing and pagination.** The hosted API returned 21 synthetic
  submissions for account A in pages of 15 and 6, and 17 for account B in
  pages of 15 and 2. Each expected ID appeared once in newest-first order.
  Combined date and status filters returned the expected 5 rows for A and
  10 for B. The read-only user in A saw the same 21 authorized submissions.
- [x] **Account isolation and cleanup.** Every returned row belonged to the
  signed-in account. Both admins' requests for the other account and the
  read-only user's request for B returned HTTP `403`. All 38 synthetic
  records and the temporary verifier were removed.

The production-configured candidate still needs the patched package and
the same listing checks against its approved client mappings.
[Java dependency pins `b08d7ab`](https://github.com/cericVeritas/veritas/commit/b08d7ab0b1543d73a7162b64c97e1108f4f7a887) ·
[Release blockers](#release-blockers)

#### Pre-release legacy API dependency update

Verified December 23, 2026 ET on an isolated install of the patched legacy
API and through the hosted pre-release API. The hosted middleware uses its
own lockfile. The live middleware ZIP matched that lockfile across all
118 installed packages by version.

- [x] **Dependency audits.** Both `npm audit` and `npm audit --omit=dev`
  reported zero findings on the patched legacy API lockfile, down from
  22 flagged packages. The hosted middleware runtime audit also reported
  zero findings. [Legacy API lockfile](../package-lock.json) ·
  [Pre-release middleware lockfile](package-lock.json)
- [x] **API regression tests.** All 75 tests passed on Node.js `22.24.0`,
  including 37 legacy API and 38 pre-release middleware tests. Updating
  `esm-wallaby` to `3.2.35` resolved the Node.js 22 startup crash in the
  legacy sign-in suite. The patched legacy API requires Node.js
  `20.19.0` or later. [Legacy API manifest](../package.json)
- [x] **Hosted Express sign-in and account isolation.** Four synthetic
  identities signed in and passed token verification. A dual-account user
  switched from an administrator role in A to a read-only role in B and
  back. Own-account claims and Employer Groups loaded. The API denied
  eight cross-account reads across claims, files, and groups, two
  unauthorized account switches, and two unauthorized account selections
  at sign-in. The read-only contract write returned HTTP `403`. The
  temporary verifier was removed.

The production-configured candidate still needs verification with the
patched lockfile and approved customer mappings. Rotation or revocation
of the previous SMTP credential remains a release blocker.
[Legacy API dependency commit `6eaa11c`](https://github.com/cericVeritas/veritas-dashboard-api/commit/6eaa11c793735faf6823460718dee00776be2ace) ·
[Release blockers](#release-blockers)

#### Pre-release invitation mail secret verification

Verified December 23, 2026 ET in the isolated `us-east-1`
`fiducia360-pre-release-accounts` stack. The deployed middleware ZIP
matched SHA-256
`cdd81a0f690b3cff419375e08d12d6575632a33e0981067edef985313e3fd3a0`.

- [x] **Legacy mailer.** Removed the embedded SMTP credential and read the
  transport settings, sender, and credentials from the Secrets Manager
  secret identified by `INVITATION_MAIL_SECRET_ARN`. Regression tests
  covered TLS, reading the current credential, and error redaction.
  [Legacy mailer](../services/mailer.js) ·
  [Mailer regression tests](../test/invitationMailSecret.test.cjs)
- [x] **Pre-release configuration.** CloudFormation set
  `StagingInvitationMailSecretArn` for the hosted middleware and granted
  its role read access to that specific secret. The secret supplies the
  approved sender and SES transport. The existing scoped SES role
  authorizes delivery. [Account stack](fiducia360-pre-release-accounts.yaml) ·
  [Private inbox stack](fiducia360-pre-release-invitation-inbox.yaml)
- [x] **Delivery and signup.** A synthetic admin invited an analyst, and
  the message arrived in the private pre-release inbox. The link from
  that message opened signup and worked once. The API rejected a replay
  and a redemption attempt with another account. The analyst signed in
  with read-only access to the inviting account, and the other account's
  data request returned HTTP `403`. The temporary verifier and synthetic
  profile and invitation records were removed. The delivered message was
  retained in the private inbox.
- [x] **Regression and dependency checks.** All 78 API tests passed on
  Node.js `22.24.0`, and the legacy API runtime dependency audit reported
  zero findings.

Rotation or revocation of the previous SMTP credential remains open.
[Invitation mail implementation `a6be849`](https://github.com/cericVeritas/veritas-dashboard-api/commit/a6be849cdbfb573f3f0dbf6218d5b8322631cffa) ·
[Release blockers](#release-blockers)

#### Pre-release SMTP rotation rehearsal

Verified December 23, 2026 ET against the running pre-release middleware.
The secret reference and deployed package digest matched the previously
verified mail configuration. The middleware read its sender and transport
from Secrets Manager and authenticated to SES through its scoped IAM role.

- [x] **Inbox delivery and signup.** A fresh synthetic analyst invitation
  reached the private inbox. The emailed link opened the signup page and
  could be redeemed once. Replay and redemption against the other account
  were rejected.
- [x] **Sign-in and isolation.** The new analyst signed in with read-only
  access to the inviting account. Access to the other account was denied.
  The temporary verifier, synthetic profile, and invitation record were
  removed. The received message was retained in the private inbox.

The [legacy mail hotfix and rollback rehearsal](#pre-release-legacy-mail-hotfix-and-rollback)
also verified the production application's legacy invitation and signup
handlers in isolation. The production sender was verified after this
rehearsal. AWS production sending is enabled. Credential disablement
remains pending.
[Production SES setup](#production-ses-identity-and-sending-access) ·
[Production SMTP rotation runbook](production-smtp-rotation.md)

#### Pre-release legacy mail hotfix and rollback

Verified December 23, 2026 ET in a temporary pre-release stack with a
dedicated DocumentDB fixture database. Both release candidates use the last
verified production API revision `56cb40fcc9c0425a1bd9652a4a0e3cc29b5ce5c7`
as their baseline. The hotfix revision is `da4716e703cc12ed1b30ef04bef87c54b15edf8a`.
The mail-disabled rollback revision is `347710c0ac71278f6a24a7dc3e945240c4701499`.

The SHA-256 checksums below cover the release bundles and their source archives.

~~~text
d53d4383acf700865c21d76db603e691ecd879f0616b71584e197eb80031c361  smtp-hotfix.bundle
edbadb628244ae11ae19de0c27ec772cf2309c216350aad11f1fcba0de53c010  smtp-hotfix-source.zip
6bf9b615cd1a968d82e19d3fd58496327ff311f2fd0252fa025c536ba86233cf  smtp-mail-disabled-rollback.bundle
16b6363e61598e4fba33c3235bdbdaaad87377fe047e622229dfb2e74b99b5d3  smtp-mail-disabled-rollback-source.zip
~~~

- [x] **Legacy delivery and signup.** The hotfix sent synthetic invitations
  through the Secrets Manager-configured SES sender to the private inbox.
  One emailed legacy `/signup` link was redeemed on the hotfix. Replay was
  denied, and a fresh sign-in confirmed the role and account stored on the
  invitation.
- [x] **Mail-disabled rollback.** The same pre-release service switched to
  the rollback artifact with its fixture database intact. New invitation
  requests returned HTTP `503` before any invitation was written. The
  second link sent by the hotfix still opened signup and was redeemed once.
  The new user signed in with the invited role and account.
- [x] **Regression checks and cleanup.** All five existing auth and
  log-redaction tests passed on each candidate on Node.js `22.24.0` and
  `23.11.1`. Both archive checks found the previous embedded credential
  absent. The temporary stack, fixture database, and database user were
  removed. The shared pre-release middleware kept its prior deployed digest.

The live production API baseline, transaction support for the selected
mail cutover, sender configuration, and cutover approvals still need
confirmation. SES production sending access is enabled. Rotation or
revocation of the previous SMTP credential remains a release blocker.
[Production SMTP rotation runbook](production-smtp-rotation.md) ·
[Release blockers](#release-blockers)

#### Production SES identity and sending access

Verified December 24, 2026 ET in `us-east-1`. The approved From address
is `invitations@notify.fiducia360.io`.

- [x] **SES identity.** SES verified `notify.fiducia360.io` for sending.
  Easy DKIM signing is enabled with an RSA-2048 key, and SES reports
  `SUCCESS` for DKIM and custom MAIL FROM. The MAIL FROM domain is
  `bounce.notify.fiducia360.io` with `REJECT_MESSAGE` on MX failure.
- [x] **Public DNS.** Route 53 change `C03605423HB33P2U7GG8C` reached
  `INSYNC`. Authoritative DNS and a separate DNS lookup both returned the
  six approved values below. Each record has a TTL of 300 seconds.

| Name | Type | Value |
| --- | --- | --- |
| `umbk5taajcewucc4kdvn76bfvvsaxpyu._domainkey.notify.fiducia360.io.` | CNAME | `umbk5taajcewucc4kdvn76bfvvsaxpyu.dkim.amazonses.com.` |
| `ut36st2pywrn6secg3aktvu4ywsx6zfp._domainkey.notify.fiducia360.io.` | CNAME | `ut36st2pywrn6secg3aktvu4ywsx6zfp.dkim.amazonses.com.` |
| `vp2zijboedgpk6qszvqwinvw3kwis7hs._domainkey.notify.fiducia360.io.` | CNAME | `vp2zijboedgpk6qszvqwinvw3kwis7hs.dkim.amazonses.com.` |
| `bounce.notify.fiducia360.io.` | MX | `10 feedback-smtp.us-east-1.amazonses.com.` |
| `bounce.notify.fiducia360.io.` | TXT | `v=spf1 include:amazonses.com ~all` |
| `_dmarc.notify.fiducia360.io.` | TXT | `v=DMARC1; p=reject; adkim=s; aspf=r` |

- [x] **Sending request and support reply.** The transactional access request
  was submitted, and SES initially reported `DENIED`. AWS Support requested
  further information before a final decision. The approved reply was posted
  at 12:42 p.m. ET and verified in the case history. It covers the sender,
  transactional use case, recipient source, bounce and complaint handling,
  sample invitation, and the approved estimate of up to 20 invitations per
  active onboarding day. The case showed **Customer action completed** after
  posting. [AWS Support case 179813363300745](https://support.console.aws.amazon.com/support/home#/case/?displayId=179813363300745&language=en)
- [x] **Sending approval.** A read-only SES `GetAccount` check in account
  `788082721267` on December 28, 2026 at 19:35 UTC returned
  `ProductionAccessEnabled: true` and `SendingEnabled: true` in `us-east-1`.
  [SES account dashboard](https://us-east-1.console.aws.amazon.com/ses/home?region=us-east-1#/account)
- [ ] **SMTP cutover and credential rotation.** Run the production canary
  after cutover approval. Rotate or revoke the previous credential after
  the canary passes.
  The production API and previous SMTP credential remain unchanged.
  [SMTP rotation runbook](production-smtp-rotation.md#production-cutover-after-approval)

#### Hosted Chrome upload verification

Verified December 24, 2026 ET in `us-east-1` on the isolated
`fiducia360-pre-release-accounts` middleware and account-aware frontend.
Chrome simulated file drops on Employer Groups. The deployed frontend
sent both uploads to the hosted API. The served frontend revision was
`fiducia360-pre-release-upload-routing-104636d8f816`, and the middleware
ZIP matched SHA-256
`a747af74797ca6b9d27d1d4f25c8aea509a79208a5b9338f79aa5fce3c6e2d20`.

- [x] **837 intake for Synthetic TPA A.** The Professional 837 queued in
  Audit and Reprice under the active account. After confirmation, the API
  accepted the upload and Chrome showed **Uploaded · awaiting intake**.
  The browser submission ID
  `e1a16358511c429569ecc9eeef3aa96bd84c2c66060ead4e0899a30481e591d3`
  matched the ID derived from the versioned S3 object.
- [x] **Legacy flat-file upload for Synthetic TPA B.** Switching accounts
  cleared the previous account's upload detail. The custom text file sent
  from Employer Groups reached `/api/file/upload` and was stored under B.
- [x] **Storage and cleanup.** The two objects were stored in their expected
  client partitions. S3 recorded a version for each object, and both
  SHA-256 checksums matched the submitted files. Both uploads used the private
  synthetic bucket. The temporary smoke page was removed and the test operator
  was revoked. Later, the [isolated claims engine](#pre-release-837-pricing-reconciliation-and-delivery)
  began processing new 837s from the two fixture clients.
- [x] **Regressions.** All 37 frontend tests passed for the routing fix.
  All 45 middleware tests passed for synthetic intake, including the
  fixture client's operator permission and preservation of flat-file bytes.

| Fixture | Client partition and S3 prefix | Bytes |
| --- | --- | ---: |
| `F360-Synthetic-Upload-20261225003529.837` | `intake/fiducia-prerelease-a/` | 578 |
| `F360-Custom-Flat-20261225003529.txt` | `legacy-flat-files/fiducia-prerelease-b/` | 30 |

The production-configured upload, processing, and delivery checks are
still open. Production was unchanged.
[Hosted Audit and Reprice](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/claims/submissions) ·
[Release blockers](#release-blockers)

#### Pre-release 837 pricing, reconciliation, and delivery

Verified December 24, 2026 ET (December 25 UTC) in `us-east-1` on the hosted
account-aware pre-release API and the dedicated
`fiducia360-pre-release-claims-engine` Step Functions workflow. Synthetic
TPAs A and B signed in to their own accounts and each submitted a fresh 837.
The workflow used the approved read-only OpenSearch source and fixture
configuration without contract overrides.

| Fixture | Client | Matched code and source | Matched allowed | Unmatched allowed | Claim allowed | Claim savings |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Professional 837 | `fiducia-prerelease-a` | CPT `99213`, CMS fee schedule | $140.67 | $30.02 | $170.69 | $929.36 |
| Institutional 837 | `fiducia-prerelease-b` | HCPCS `G0463`, OPPS | $181.29 | $30.02 | $211.31 | $888.74 |

- [x] **Intake and archiving.** Each versioned S3 upload started a workflow
  execution. The workflow results carried the same submission IDs returned
  by the API. The archived originals matched their submitted SHA-256 hashes.
  Routing
  checks excluded the legacy flat-file prefix, unmapped clients, unrelated
  buckets, and uploads without a version.
- [x] **Pricing and HCP reconciliation.** Each priced claim was billed
  $1,100.05. The unmatched `Z9999` line was billed $100.05 in each fixture.
  The 70% fallback discount produced $30.02 allowed after half-up rounding
  and $70.03 savings. For both claims, the two line-level HCP 10 amounts and
  savings summed exactly to the claim-level HCP 10 amounts and savings.
- [x] **999 validation and claim holds.** Both 999s reported structural
  acceptance with `IK5*A` and `AK9*A*1*1*1`. Each file had one zero-billed
  claim. The engine recorded it in DynamoDB as `NONPOSITIVE_BILLED`,
  included its reference and reason in the exception report, and excluded
  it from the returned 837. Both submissions completed as `WITH_EXCEPTIONS`.
- [x] **Delivery and account isolation.** The assigned client downloaded
  its repriced 837, 999, and CSV exception report through the hosted API.
  All six downloads matched the files published under the client-specific
  `837/`, `999/`, and `exceptions/` outbound prefixes byte for byte.
  Requests for the other account's submission and all three files returned
  HTTP `404` through the signed-in account's route.
- [x] **Regression tests.** All 115 Java claims-engine tests passed.

| Fixture file | Hosted submission ID |
| --- | --- |
| `F360-PRE-60808900-837P.837` | `4b22d144ef1c0f808f3bf0ab01849abd3b7c937b1a5b0f1397137e85ec57511d` |
| `F360-PRE-60808900-837I.837` | `0123e079ade32b2a10fd08af582e2f16c344330c1688895d3404a1b62b9d988f` |

The deployed Java JAR SHA-256 was
`52b7986873f65e1b70e4694b11e847a71a56feb96b49086e5dc17e3e2004b6fa`.
The workflow definition SHA-256 was
`823c84c6e54eaa9b6fc3ecce530b7ad5fb2adca3af5cd50d8b81cb9c8456f1e7`.
Customer-specific intake and delivery, audit inputs, and decommissioning
remain open on the [release blockers](#release-blockers) list.

#### Pre-release Chrome Employer Groups 837 smoke test

Verified December 24, 2026 ET (December 25 UTC) in Chrome on the hosted
account-aware pre-release site in `us-east-1`. A temporary same-origin
test page dispatched synthetic file drop events to Employer Groups.

| 837 fixture | Active account | Claim HCP allowed | Claim HCP savings | Hosted submission ID |
| --- | --- | ---: | ---: | --- |
| `F360-CHROME-012944811-837P.837` | Synthetic TPA A | $170.69 | $929.36 | `596b3044bd008df6aacb5010b15a10d121df1194c7041505a1d304d7cb011749` |
| `F360-CHROME-012944811-837I.837` | Synthetic TPA B | $211.31 | $888.74 | `ccbc8654a8e676ed5556488412b0214904d5caf087f932794e115c449d16ad49` |

- [x] **Employer Groups routing.** The Professional file appeared in Audit
  and Reprice's ready-to-upload queue under Synthetic TPA A. After switching
  to Synthetic TPA B, the Institutional file queued under B. Both files were
  submitted from their queues and showed **Results ready with exceptions**.
- [x] **HCP reconciliation.** Each returned 837 contained one priced claim
  billed at $1,100.05. The two rounded service-line allowed amounts and
  savings summed exactly to the claim-level HCP 10 values shown above.
- [x] **Chrome downloads.** For each submission, Chrome saved the repriced
  837, 999, and CSV exception report. All six files matched the sizes and
  checksums of their published pre-release S3 copies. Both 999s reported
  structural acceptance (`AK9*A*1*1*1`). Each report listed one
  `NONPOSITIVE_BILLED` claim, which was excluded from the returned 837.
- [x] **Test cleanup.** The original pre-release site artifact was restored
  and the temporary synthetic operator was revoked.

Repeat with approved client mappings, permissions, and delivery
destinations on the production-configured candidate.
[Release blockers](#release-blockers)

#### Pre-release 837 audit verification

Verified December 25, 2026 ET in the isolated
`fiducia360-pre-release-claims-engine` workflow in `us-east-1`. Four synthetic
submissions covered Professional and Institutional 837s under the default
review policy and explicit client-level `DENY` actions. The smoke test used
a synthetic NCCI procedure pair and an $80 billed-per-unit threshold.

| 837 fixture | Account and audit policy | Audited claim HCP allowed | Audited claim HCP savings | Submission ID |
| --- | --- | ---: | ---: | --- |
| `F360-AUDIT-181245964-A-837P.837` | Synthetic TPA A, default review | $120.00 | $280.00 | `4e62cc548814806e75d34535a3e52c12d69c9615621ad6dbe6bf62a34f0e806e` |
| `F360-AUDIT-181245964-A-837I.837` | Synthetic TPA A, default review | $120.00 | $280.00 | `ee24fb98bd627e16c4cd9e80950298d4a4d9afc13d541cf69377b9b150bf95fd` |
| `F360-AUDIT-181245964-B-837P.837` | Synthetic TPA B, configured denial | $30.00 | $370.00 | `b8118e8894a3a97ba3b53767c65e7a206cb6fac331c6c284cb17a1fff0a0e1dc` |
| `F360-AUDIT-181245964-B-837I.837` | Synthetic TPA B, configured denial | $30.00 | $370.00 | `2b9ca823935756314ee06dbfd10afff8ee25646472717ab90f1cd1fedc4f3f33` |

- [x] **Default review.** The private pricing decisions recorded `NCCI` on
  service line 2 and `BILLED_ANOMALY` on line 3 for both claim types. The
  returned 837s kept those lines at $30.00 and $60.00 allowed, respectively,
  without recipient-facing audit notes.
- [x] **Configured denials.** Only the two flagged lines received $0 allowed,
  HCP `00`, and `NTE*TPO*AUDIT FAILURE` in each returned 837. The unaffected
  service line kept its $30.00 allowance. Claim-level HCP `10` reconciled
  exactly to the line-level allowed amounts and savings in all four files.
- [x] **Controls and acknowledgments.** Same-pair codes on separate service
  dates and a line billed at the threshold produced no findings in the
  control claims. All four controls priced normally, and all four 999s
  reported structural acceptance. All four workflows succeeded.
- [x] **Regressions and cleanup.** All 121 Java tests passed. The temporary
  client denial actions were removed after verification.

Deployed Java JAR SHA-256 was
`67b1cfa869372a508dc021fe43a0f821f3a39c059a65f5f767949b11908b6336`.
[Release blockers](#release-blockers)

#### Pre-release pilot SFTP verification

On December 25, 2026, both approved client IDs completed an SFTP rehearsal
in isolated pre-release in `us-east-1`, with a temporary AWS Transfer Family
endpoint and independent credentials for each pilot. Each pilot used the
`inbox`, `archive`, and `outbound` folders under its own
`/fiducia360/<clientId>/` path. Both synthetic client profiles had
`expect999` enabled for this test.
[Approved folder layout](production-pilot-proposal.md#approved-pilot-claims-routing)

| Client ID | Synthetic fixture | Submission ID | Reconciled HCP `10` allowed | Reconciled savings |
| --- | --- | --- | ---: | ---: |
| `f360-pilot-a` | Professional `F360-SFTP-25163802-A-837P.837` | `7be7210dd27ee0c59c0d7739c3b3e1aa5d7abf5dd50e75cb45dfd4ff312c5c23` | $170.69 | $929.36 |
| `f360-pilot-b` | Institutional `F360-SFTP-25163802-B-837I.837` | `0c06820b98241ac550f75cdc389d524f9329daed701a6d8f7096774e533d1f7c` | $211.31 | $888.74 |

- [x] **Intake and archive.** The scheduled poll staged both SFTP uploads
  as versioned S3 objects. Each inbox was clear of files after processing.
  Each original moved to its client's archive, and its SHA-256 matched
  the uploaded fixture. Both Step Functions executions succeeded.
- [x] **Outbound delivery.** Each pilot downloaded its repriced 837, 999,
  and CSV exception report from its own outbound folder over SFTP. All six
  downloads matched the published artifacts.
- [x] **Acknowledgment and holds.** Both 999s confirmed structural acceptance.
  Each returned 837 contained one priced claim with reconciled HCP totals.
  Each exception report and the corresponding database record listed the
  single `NONPOSITIVE_BILLED` claim omitted from that 837.
- [x] **Versioned storage and cleanup.** The initial SFTP rename required
  `s3:GetObjectVersion` and `s3:DeleteObjectVersion` on the isolated pilot
  roles, scoped to their respective test prefixes. Both temporary stacks and
  local private test keys were removed after verification. Synthetic storage
  was retained as evidence.
  [AWS Transfer Family role requirements](https://docs.aws.amazon.com/transfer/latest/userguide/requirements-roles.html)

Production pilot confirmations remain open for customer assignments, the
authoritative registry, each production SFTP connection and folder access,
and each partner's 999 preference.
[Customer activation checks](#customer-pilot-activation-checks)

### Rebuild the zero-user candidate

Use the [verified frontend and API source pins](#verified-zero-user-candidate-rebuild)
in clean checkouts. Use Node.js `22.24.0`, pnpm `10.11.0`, npm
`10.9.2`, and PowerShell `7.7.0`. Install from the committed lockfiles.

```powershell
# In the frontend checkout
pnpm install --frozen-lockfile
pnpm test
$env:REACT_APP_PUBLIC_SIGNUP_ENABLED = 'true'
pnpm run build:pre-release
Remove-Item Env:REACT_APP_PUBLIC_SIGNUP_ENABLED

# In the API checkout
npm --prefix staging ci --omit=dev
npm --prefix staging test
pwsh -NoProfile -File staging/package-zero-user-candidate.ps1 -FrontendPath ../veritas-dashboard -OutputDirectory ../fiducia360-release
```

The pre-release build mode uses a relative API URL. The packaging command
writes portal, resolver, and signup writer ZIPs plus a manifest recording
both Git revisions, the public DocumentDB CA digest, and the archive
checksums. The portal ZIP serves the exact frontend source revision from
`/revision.txt`. The rebuild is local and requires a separate production
deployment review. [Verified production portal v2](#portal-v2-accountless-go-live-smoke-test)

### Deployment

- [x] Record the approved December 29 preflight window and Calvin Eric
  as release owner and rollback operator for `pilot.fiducia360.io`.
  [Passed production preflight](#december-29-zero-user-production-preflight)
- [x] Record Calvin's accountless pilot launch approval and the three
  deferrals. Customer onboarding follows its separate activation checks.
  [Launch decision and results](#production-accountless-pilot-go-live)
- [ ] Before the SMTP cutover, use the verified SES production sending
  access in `us-east-1`. Verify the configured sender and smoke mailbox,
  and confirm the scoped role, secret, live API baseline, and database
  transaction support. Match the selected artifacts to the rehearsed checksums.
  [Verified artifacts](#pre-release-legacy-mail-hotfix-and-rollback) ·
  [SMTP cutover steps](production-smtp-rotation.md#production-cutover-after-approval)
- [ ] Record frontend, middleware, and Java SHAs, artifact checksums, deployed
  versions, and configuration versions. Carry forward the
  [verified zero-user checksums](#verified-zero-user-candidate-rebuild).
  Verify authentication and database log redaction in the exact assembled
  release and rollback artifacts. Confirm
  the API build selected for either path uses the current signing key.
- [ ] Rehearse full-release deployment and rollback in staging. Validate
  tenant and contract migration, pricing feeds, backup restoration, and alerts
  for failures, throttling, and delayed delivery. Agree on operational
  thresholds. [Completed zero-user portal rehearsal](#isolated-pre-release-zero-user-deployment-and-rollback)
- [x] Recheck the existing portal v2 route at `pilot.fiducia360.io` and
  verify the launch safeguards before declaring the accountless pilot live.
  The revised candidate uses [role and account authorization](#customer-workflow-authorization)
  for customer workflows. Track customer setup in the
  [activation checks](#customer-pilot-activation-checks).
  [Launch verification](#production-accountless-pilot-go-live)

### Verification

- [ ] Confirm the served final revision, production API origin, login
  redirects, and HTTP 200 for all redesigned direct links, including Employer
  Groups and invitation signup. Recheck account switching, page roles,
  scope, and rate permissions across two distinct synthetic accounts with
  administrator and read-only identities.
  [Verified live accountless access](#production-pilot-signup-verification)
- [ ] On the production-configured candidate, use approved test inboxes
  and redeem first-administrator and analyst invitations for synthetic
  accounts. Verify synthetic account-to-client mappings and staff-only
  access to the onboarding page. Verify analyst write requests are denied
  by the API. Link a synthetic indexed claim and upload, link, and download
  a test document in Employer Groups. Verify that the second account's
  read, link, and download requests are denied.
  [Hosted review evidence](#hosted-harbor-a-and-cedar-b-chrome-isolation-and-cleanup)
- [ ] Repeat the hosted Contract Portal checks on the final release artifact
  and production-configured origin. Verify `appliesTo` and rate fields,
  scoped rendering, and foreign-contract denial. With both verified tables
  and the account-scoped roles wired in, verify administrator rate changes,
  matching history events, and analyst write denials using synthetic accounts.
  [Hosted Contract Portal retest evidence](#hosted-contract-portal-retest-and-cleanup)
- [ ] Verify the candidate runs the scanned Java listing package. Check date
  and status filters, complete cursor pagination, and cross-account denial
  for both administrators and the read-only analyst.
- [ ] Run synthetic Professional and Institutional 837s. Check pricing-source
  selection, fallback, contract precedence, audit outcomes, HCP reconciliation,
  existing HCP passthrough, 999 validation, and claim holds. Verify
  decommissioning outcomes before activating the deferred rule for customer
  claims.
  [Pre-release 837 audit verification](#pre-release-837-audit-verification) ·
  [Customer pilot activation checks](#customer-pilot-activation-checks)
- [ ] On the production-configured candidate, verify account-scoped browser
  routing for synthetic 837s, CSVs, and custom flat files. Exercise synthetic
  SFTP and Dropbox intake. Check archiving, artifact destinations, retries,
  and exclusion of held claims from the returned 837. Compare latency, memory,
  throttling, and queue age with the agreed thresholds.
  [Chrome 837 smoke test](#pre-release-chrome-employer-groups-837-smoke-test) ·
  [Hosted synthetic upload evidence](#hosted-chrome-upload-verification) ·
  [Isolated pricing and delivery evidence](#pre-release-837-pricing-reconciliation-and-delivery)

### Rollback

The [isolated zero-user rehearsal](#isolated-pre-release-zero-user-deployment-and-rollback)
verified restoring the pre-release portal v1 route and preserving accountless
session access. The [production preflight](#december-29-zero-user-production-preflight)
verified production portal v1 and its API Gateway permission. Calvin Eric is
the rollback operator. A production switch still requires approval. The checks
below cover recovery for the full release.

- [ ] Pause pilot intake and outbound delivery on an isolation, pricing, routing,
  or operational threshold failure.
- [ ] For an invitation mail failure, pause invitation creation. If the API
  build regresses, restore the rehearsed mail-disabled artifact with the
  current JWT key and database configuration. Keep the old SMTP credential
  revoked after provider confirmation. [SMTP rollback](production-smtp-rotation.md#rollback)
- [ ] Restore the verified Amplify bundle and the recorded API and workflow
  versions. Keep the current signing key and use a build with both log fixes.
  Preserve in-flight executions, archived originals, holds, delivery receipts,
  account memberships, invitation records, and employer-group links and documents.
- [ ] Reconcile by submission ID and S3 object version before replay. Confirm
  which outputs recipients received and rerun the previous-release smoke checks
  before reopening intake.
