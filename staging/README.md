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

Package `staging/handler.cjs` and `services/claimsSubmissions.cjs` at those
relative paths in the Lambda ZIP. The Lambda Node.js runtime provides the AWS
SDK. Deploy `fiducia360-preview.yaml` with an immutable CodeKey and the
`SubmissionListFunctionArn` output from the staging transaction stack.
