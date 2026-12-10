# Fiducia360 staging preview middleware

The frontend workflow deploys the `fiducia360-redesign` branch to Amplify
`staging` with `REACT_APP_CLAIMS_ENGINE_ENABLED=true` and
`REACT_APP_VERITAS_API_URL` set to this stack's `ApiEndpoint`. The staging
middleware reuses the organization-scoped submission route and invokes only the
private Lambda identified by `ListingArn`.

This stack accepts two synthetic identities. The `TestIdentityASecret` and
`TestIdentityBSecret` outputs identify their sign-in credentials in AWS Secrets
Manager. Use their generated email and password in the staging sign-in form.
Each user sees records for the synthetic client configured for that identity.
The middleware signs sessions that expire after 45 minutes.

Run `npm ci --omit=dev --prefix staging`. Package the `.cjs` files under
`staging/`, `staging/node_modules/`, and `services/claimsSubmissions.cjs`
at those relative paths in the Lambda ZIP.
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
substrings. An authenticated user can edit or deactivate contracts in their
organization. Updates check the record revision to avoid overwriting a more
recent change. Staging repricing takes an active-contract snapshot at intake.
Contract history records the signed-in operator, UTC timestamp, and changed
fields in the same DynamoDB transaction as each saved change. The history
endpoint is scoped to the same organization as the contract. Identifier changes
are recorded without storing member IDs or provider TINs in history. Contracts
created before tracking began may have only later history entries.

Audit and Reprice accepts 837 uploads up to 4 MiB. Uploads go to the
versioned staging intake bucket and use the existing claims workflow.
The transaction index verifies ownership before the API reads submission
details or returns a two-minute attachment link to a published result.
