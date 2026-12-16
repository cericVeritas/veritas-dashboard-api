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
`staging/`, `staging/node_modules/`, `services/claimsSubmissions.cjs`, and
`services/verifyPassword.cjs` at those relative paths in the Lambda ZIP.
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

## Production readiness checklist

**The redesign release is on hold.** The production JWT hotfix and key rotation
were completed on December 14, 2026. Express organization permissions passed
staging verification. The redesign release gates below remain open.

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

- [ ] **Production identity and API integration.** Connect the complete production
  API to the production membership source. The staging directory contains
  synthetic users. The reviewed legacy Express login still resolves a requested
  organization without a membership-filtered lookup on that branch of the login
  handler. Require server-side organization checks for sign-in, claims, artifacts,
  contracts, and rate changes. Verify the production API origin, pilot tenant
  mappings, and the two-organization and reader checks in a production-configured
  pre-release environment.
  [Reviewed Express login](https://github.com/cericVeritas/veritas-dashboard-api/blob/52ec95c23177b6322df785026416703ebb913bdd/controllers/SecurityController.js#L112)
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
  flat-file paths. [Frontend drop handler](https://github.com/cericVeritas/veritas-dashboard/blob/da9576853dcb3bb86b95f70c906040d33932a0d2/src/App.js#L122) ·
  [Legacy upload endpoint](https://github.com/cericVeritas/veritas-dashboard/blob/da9576853dcb3bb86b95f70c906040d33932a0d2/src/hooks/useData.js#L393)
- [ ] **Reproducible deployment and rollback.** The last production hosting
  review recorded manually deployed Amplify `dev` job 5. A read-only follow-up
  returned HTTP 404 on all six redesigned routes on the `dev` hostname.
  Retrieve and verify the release bundle, capture the deployed transaction
  stack template and configuration, pin API and claims workflow versions, and
  rehearse restoring the full release in staging.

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
  HTTP 200 for all six redesigned direct links. Verify allowed and denied actions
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
