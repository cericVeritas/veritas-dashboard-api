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

Package `staging/handler.cjs`, `staging/openSearch.cjs`, `staging/priceLookup.cjs`,
`staging/priceMap.cjs`, and `services/claimsSubmissions.cjs` at those relative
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
