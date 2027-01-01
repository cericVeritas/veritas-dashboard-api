# Fiducia360 production pilot proposal

**The [production accountless pilot](#production-accountless-pilot-launch) is live at pilot.fiducia360.io. Customer onboarding has its own approvals.**

The isolated synthetic pilot passed the Chrome checks on December 19, 2026 ET.
Calvin confirmed that the two existing production accounts are test records
and that production has no onboarded users attached to an account. The
[first customer pilot onboarding plan](#first-customer-pilot-onboarding-plan)
starts with two new customer accounts. The
[production readiness checklist](README.md#production-readiness-checklist)
tracks the release gates. Calvin approved empty starting workspaces, the
dedicated DynamoDB table and private S3 bucket, the DocumentDB target and
private network, the three grants and secret bindings, and the client IDs
and SFTP layout for both slots. The pilot CloudFormation stack created the
workspace resources and three Secrets Manager entries in account
`788082721267`, region `us-east-1`. The
[DocumentDB network stack](#approved-documentdb-target-and-private-network)
deployed the verified private subnets, security groups, ingress rule, and
Secrets Manager endpoint. Calvin Eric, the production DBA and Secrets Manager
owner, verified all three principals and their grants through the private
Session Manager path. The three secrets have current versions, and the
temporary relay was removed. The three pilot Lambdas passed live private
TLS, DocumentDB authentication, and read-permission checks using their exact
secret bindings. Both synthetic accounts passed the isolated pre-release
write and account isolation rehearsal. Harbor A and Cedar B also passed the
[private production DocumentDB rehearsal](#production-documentdb-write-and-account-isolation-rehearsal),
and Compass independently confirmed zero remaining fixtures or probes.
The [hosted Chrome review](#hosted-harbor-a-and-cedar-b-chrome-isolation-and-cleanup)
then verified Harbor A and Cedar B isolation using the approved DocumentDB,
DynamoDB, and S3 bindings. Cleanup was verified at zero across all three
stores. The [hosted Contract Portal retest](#hosted-contract-portal-retest-and-cleanup)
confirmed the `appliesTo` fix, both accounts' contract isolation, and zero
fixtures after cleanup. The [production Contract Portal stack](#production-contract-portal-storage-and-iam)
created the verified contract registry, change-history table, and four
scoped IAM roles. The [isolated pre-release runtime](#pre-release-contract-portal-scoped-runtime)
verified account-scoped role selection, rate changes and denials, and change
history. The [initial Contract Portal deployment](#verified-paused-production-contract-portal-runtime)
verified table and role bindings. The [production pilot signup deployment](#deployed-production-pilot-signup)
now uses the published read-only resolver and the private signup writer.
A synthetic user redeemed a delivered verification link and signed in to
Contract Portal in Chrome. The [production Contract Portal rehearsal](#production-contract-portal-rehearsal)
then verified Harbor A and Cedar B's rate permissions, isolation, and change
history on portal version `3`. The pilot returned to version `2`, and
cleanup confirmed zero of the 14 rehearsal fixtures remained. Calvin approved
`pilot.fiducia360.io` for zero-user go-live. The [portal v2 accountless smoke
test](#portal-v2-accountless-go-live-smoke-test) passed signup, inbox delivery,
email redemption, and Contract Portal-only access. The
[pinned zero-user candidate rebuild](#pinned-zero-user-candidate-rebuild)
then verified the source revisions, tests, and repeatable ZIP checksums.
The [isolated pre-release rehearsal](#isolated-pre-release-zero-user-deployment-and-rollback)
passed signup and accountless Contract Portal access before restoring the
pre-release v1 baseline. The [December 29 production preflight](#december-29-zero-user-production-preflight)
passed on the existing portal v2 route. Calvin Eric owns the release decision
and rollback. The [hosted workspace review](#december-29-hosted-membership-workspace-and-recovery-review)
found missing workspace grants. The [isolated Harbor and Cedar recovery rehearsal](#december-29-harbor-and-cedar-isolated-recovery-rehearsal)
passed both restore paths and verified cleanup. The
[December 30 production backup verification](#december-30-production-backup-verification)
confirmed the first scheduled DynamoDB copy with the approved key and
90-day retention, the first S3 continuous restore range, and restoration
of the original daily backup schedules. Scoped recovery access and the
primary DynamoDB snapshot key discrepancy remain open.
The [latest isolated Chrome rehearsal](#isolated-pre-release-role-and-invitation-rehearsal)
verified visitor signup, staff provisioning, emailed invitations, and
Harbor and Cedar workspace access on the redesign commits. The
[private production candidate](#private-production-role-based-access-candidate) now has four verified Lambda
versions, private DocumentDB TLS access, and scoped permissions. The
public pilot still uses portal v2. Access follows the user's roles and
active account grants. Customer and partner routing
confirmations are tracked in the [onboarding plan](#first-customer-pilot-onboarding-plan).
[Release gates](README.md#release-blockers)
[Approved workspace storage](#approved-production-workspace-storage) ·
[Approved membership secret layout](#approved-production-membership-secret-layout) ·
[Production resource verification](#production-workspace-resource-verification) ·
[Approved claims routing](#approved-pilot-claims-routing)

## Production verification on December 20, 2026 ET

A temporary pre-release verifier used the approved private network path to
verify TLS and effective read-only access to `veritas.accounts`,
`veritas.users`, and `veritas.employerGroup`. It found both test records and
was removed after the check.

| Test record in production | `accounts._id` | Linked users | Scoped role grants | Linked employer groups | Client ID found in checked fields |
| --- | --- | ---: | ---: | ---: | --- |
| Account1 | `698c034512a93c6a01f60639` | 0 | 0 | 0 | None |
| Evidium | `6a5a3251c8349a1e56aac22a` | 0 | 0 | 0 | None |

The production user model defines `users.accountId[]` as the account
membership reference. The live probe checked both test records using ObjectId,
legacy string, and scalar references. Production sign-in reads
`users.roles[]` as user-level roles. `employerGroup.accountId` identifies the
owning account, and the group's `_users` and `_admins` arrays govern group
membership and admin authority. The live check found zero account-scoped
grants for either test record and found no separate grant catalogue among the
collections it checked. [Production user model](https://github.com/cericVeritas/veritas-dashboard-api/blob/56cb40fcc9c0425a1bd9652a4a0e3cc29b5ce5c7/models/UserModel.js#L67) ·
[Production sign-in](https://github.com/cericVeritas/veritas-dashboard-api/blob/56cb40fcc9c0425a1bd9652a4a0e3cc29b5ce5c7/controllers/SecurityController.js#L145) ·
[Employer Group model](https://github.com/cericVeritas/veritas-dashboard-api/blob/56cb40fcc9c0425a1bd9652a4a0e3cc29b5ce5c7/models/OrganizationModel.js#L44)

The account records and their settings yielded zero claims-engine client ID
references. Across the 17 enabled regions in the connected AWS account, the
inventory identified the staging claims-engine workflow and registry. The
`veritas-claims-evidium` bucket had zero entries under `config/clients/`,
the engine's registry path. The authoritative production registry and the
client assignments for the first customer pilot remain open. [Claims-engine client registry lookup](https://github.com/cericVeritas/veritas/blob/e3912b1b86ed930d7317ec53b0c540bee3239860/claims-engine/src/main/java/com/veritasallies/claims/workflow/S3TransferStore.java#L17)

## Pilot candidate verification on December 21, 2026 ET

The review package contains a portable frontend build from
`09aeea535fd7ccc13b60570fe80de6915d901a28`, the deployed pre-release
middleware from `e28e24865096815e2bb2e3d0eb3e178d2672d388`, and the
deployed Java submissions-list package. The pre-release infrastructure
and checklist baseline is `32f6f23a912836958db9a5b517858a3963daa939`.
The portable frontend uses relative API requests and passed local SPA
direct-link checks. Serve the production pilot frontend and its
`/api/*` routes from the approved HTTPS origin.
[Frontend source](https://github.com/cericVeritas/veritas-dashboard/commit/09aeea535fd7ccc13b60570fe80de6915d901a28) ·
[Middleware source](https://github.com/cericVeritas/veritas-dashboard-api/commit/e28e24865096815e2bb2e3d0eb3e178d2672d388) ·
[Infrastructure baseline](https://github.com/cericVeritas/veritas-dashboard-api/commit/32f6f23a912836958db9a5b517858a3963daa939)

| Artifact | SHA-256 |
| --- | --- |
| Portable `fiducia360-pilot-frontend.zip` | `c256a9b191f185fdf4f4a4e40f993e5203d3eedda84c1f126f407faafc0f01ec` |
| Hosted pre-release frontend ZIP | `4c990019d7a744b3e1ce8602ccb7fddb9e1d3eeafb27d398d530e830bd15ceb2` |
| `reference-middleware.zip` | `744246d3b570aea00515f83d5d88f970027e645eb723aa39914bc886457e257d` |
| `reference-submissions-list.jar` | `a88b2b77b19b57f9c4249776443848aee5e797fa9bb255ccb700e6a8923a8f2c` |

All three pre-release reference digests matched the deployed Lambda code.
The hosted site served the pinned frontend revision and sent `/api/*`
to the account-aware pre-release middleware. The middleware called the
private Java listing Lambda and used the isolated S3 claims bucket.
The pre-release transaction table's `RecentSubmissions` index was active.
[Isolated pre-release portal](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/claims/submissions)

| Check | Verified result |
| --- | --- |
| Harbor and Cedar account permissions | Both administrators and both analysts signed in. Each had one active membership. The API denied foreign group and submission requests, unauthorized account switches, and staff onboarding. Analysts could read their own records. The API denied their group creation, team access, and contract writes. |
| Account switching | An approved synthetic user switched from administrator in fixture A to read-only analyst in fixture B and back. The effective permissions followed the selected account. |
| Claims reads and downloads | The API returned only each seeded partition's submissions for `fiducia-prerelease-a` and `fiducia-prerelease-b`. An authorized reader downloaded the owner's synthetic 837 from each partition. Foreign organization routes returned `403`. A foreign file requested through the reader's own account returned `404`. Claim uploads returned `403` with isolated intake disabled. |
| Staging workflow routing | The active `veritas-claims-engine-staging` workflow had definition SHA-256 `a52f42c15c508f5d1965ae19684611ac317168f89d547ff72ad5845a8f27518f` for its canonical JSON. Existing outputs under the distinct staging test clients `f360-mxevyqmc-a` and `f360-mxevyqmc-b` included a returned 837 and an exception report for each. A had 999 enabled and a published 999. B had 999 disabled and its listed artifacts contained none. |
| Production routing inventory | Amplify `dev` still reported job `5`. The current `us-east-1` workflow inventory identified the staging claims engine, and the checked `veritas-claims-evidium` bucket still had zero client configurations. The production registry and two distinct client assignments require confirmation. |

In this pre-release baseline, the MongoDB account resolver accepted fixture
identities, and account switching and staff onboarding used the isolated
workspace. Subsequent private
DocumentDB and [hosted Chrome reviews](#hosted-harbor-a-and-cedar-b-chrome-isolation-and-cleanup)
verified the approved grants, account-scoped workspace bindings, and
synthetic permissions. Rerun the release checks on the final artifact.
Confirm each customer's recipients and claims destinations before sending
live invitations or routing live claims. [Customer activation checks](README.md#customer-pilot-activation-checks)
[Middleware membership and workspace selection](https://github.com/cericVeritas/veritas-dashboard-api/blob/32f6f23a912836958db9a5b517858a3963daa939/staging/handler.cjs#L35) ·
[Fixture resolver](https://github.com/cericVeritas/veritas-dashboard-api/blob/32f6f23a912836958db9a5b517858a3963daa939/staging/mongoAccountMembership.cjs#L5)

## Production account configuration for approval

For customer activation, select two TPAs and confirm each account's display
name and business owner. Once approved, provision the account records,
onboard the named users, and record each account's claims-engine mapping.
Both customer pilots will start with zero employer groups, documents, and
claim submissions. Production go-live can precede these steps.

| Proposed pilot slot | Customer TPA and business owner | Production `accounts._id` | Initial memberships and scoped roles | Workspace at launch | Production claims-engine `clientId` |
| --- | --- | --- | --- | --- | --- |
| Customer pilot A | Pending selection | Pending provisioning | Name one administrator and one read-only analyst | Approved empty | `f360-pilot-a` |
| Customer pilot B | Pending selection | Pending provisioning | Name one administrator and one read-only analyst | Approved empty | `f360-pilot-b` |

### Approved membership and provisioning

| Decision | Approved setup |
| --- | --- |
| Membership source | Use `veritas.accounts` and `veritas.users`. Match `users.accountId[]` to active `users.accountGrants[]`. Each grant records the account ID, active status, access level, and page roles. Honor `users.defaultAccountId` only for an active membership. |
| Invitation and role writer | Approved custom DocumentDB role with `find` on `veritas.accounts` and `find`, `insert`, and `update` on `veritas.users` and `veritas.analystInvitations`. Use a dedicated service credential. The writer verifies that team administrators invite analysts and change grants only in their active account. |
| Staff provisioner | Calvin Eric will create the two approved pilot accounts and invite their first administrators. Each TPA administrator can then invite and manage analysts in their own account. |
| Page roles | Use the tested TPA administrator and read-only analyst grants below without exceptions. |

Staff account creation and first-admin invitation issuance passed in
[isolated pre-release](#isolated-pre-release-role-and-invitation-rehearsal).
Production runtime and security verification remain open. Confirm Calvin's
production staff user ID and verify it against the qualified provisioner and
approved slots. Account creation uses the staff provisioner's separate
permissions on `veritas.accounts`.

### User memberships and page roles

Confirm the named person's work mailbox for each of the four signup
invitations. Include the production `users._id` if the recipient already
has a Fiducia360 profile. Confirm the default account for anyone authorized
on both accounts. Record a separate grant for each account so a user's
admin rights follow the active account.

| Proposed pilot slot | Assignment | Name and work mailbox to confirm | Existing `users._id` if applicable |
| --- | --- | --- | --- |
| Customer pilot A | TPA administrator | Pending confirmation | If applicable |
| Customer pilot A | Read-only analyst | Pending confirmation | If applicable |
| Customer pilot B | TPA administrator | Pending confirmation | If applicable |
| Customer pilot B | Read-only analyst | Pending confirmation | If applicable |

SES production sending is enabled in `us-east-1`. Confirm the production
sender configuration, HTTPS signup origin, and approved customer mailboxes.
Verify receipt and redemption with controlled test inboxes on the final
production-configured candidate before inviting the named customers.
[SES verification](README.md#production-ses-identity-and-sending-access) ·
[Pre-release inbox evidence](README.md#customer-onboarding-real-inbox-evidence)

| Approved role | Tested page grants |
| --- | --- |
| TPA administrator (`operator`) | `dashboard`, `audit-and-reprice`, `map-view`, `analytics`, `contract-portal`, `employer-group`, `data-feed`, `settings` |
| Read-only analyst (`reader`) | `dashboard`, `audit-and-reprice`, `analytics`, `contract-portal`, `employer-group` |

The analyst can view submissions, group records, and contracts and download
authorized files. Account, team, claim upload, group-link, and rate writes
require the active account's administrator authority and the applicable page
grant. Verify the allowed writes and reader denials against the final
production-configured API. The production resolver and switcher must read
the approved production grants for the selected account.

### Employer groups and claims-engine clients

#### Approved production workspace storage

The following resource names and settings are approved for account
`788082721267` in `us-east-1`.

| Store | Approved resource and settings |
| --- | --- |
| Dedicated DynamoDB workspace table | `fiducia360-production-pilot-workspace` uses on-demand capacity, `alias/aws/dynamodb`, 35-day point-in-time recovery, and deletion protection. Use each customer's `veritas.accounts._id` as `accountId` and `recordKey` as the sort key. After provisioning the two customer accounts, restrict runtime access to their verified partition keys. Use conditional writes for group edits and link creation. |
| Dedicated private S3 document bucket | `fiducia360-prod-pilot-documents-788082721267-us-east-1` uses SSE-KMS with `alias/fiducia360-production-pilot-documents` and S3 Bucket Keys. Versioning, all four Block Public Access controls, bucket-owner-enforced object ownership, and TLS-only access are enabled. Use `portal-documents/f360-pilot-a/` and `portal-documents/f360-pilot-b/`. Verify account ownership and the group link before issuing a short-lived download URL. |

The stack applies CloudFormation retention to the table, bucket, and
customer-managed document key. Retain document versions during the
empty-workspace rehearsal.

The workspace API resolves the active account and mapped client from
verified membership. Check group and document ownership before every read
or write. Team membership and invitation records use the approved
DocumentDB writer. Enable claim linking after confirming the authoritative
production claims registry and index and verifying the submission's client
ownership. [Empty-workspace Chrome results](README.md#harbor-and-cedar-empty-workspace-chrome-check)

#### Approved production membership secret layout

On December 28, 2026 UTC, Calvin Eric verified three dedicated users in the
`admin` authentication database. Each user has only its same-named custom
role. The verification matched the exact grants in `veritas` and confirmed
that the custom roles inherit no other roles.

| Runtime | Verified DocumentDB user and custom role | Verified collection grants |
| --- | --- | --- |
| Membership resolver | `fiducia360_production_pilot_membership_resolver` | `find` on `veritas.accounts` and `veritas.users` |
| Invitation and role writer | `fiducia360_production_pilot_membership_writer` | `find` on `veritas.accounts`. `find`, `insert`, and `update` on `veritas.users` and `veritas.analystInvitations`. |
| Staff account provisioner | `fiducia360_production_pilot_account_provisioner` | `find` and `insert` on `veritas.accounts` |

On December 28, 2026 UTC, change set `pilot-documentdb-runtime-review-20261228t044600-v2`
reached `EXECUTE_COMPLETE` and stack
`fiducia360-production-pilot-documentdb-runtime` reached `CREATE_COMPLETE`.
CloudFormation added only the three IAM roles below. AWS verified the Lambda
trust policies, inline policies, stack outputs, and exact role-to-secret
mappings on private endpoint `vpce-018e746480afdacdc`. Existing production
services were unchanged. [CloudFormation runtime IAM stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-documentdb-runtime%2F9a633d00-0279-11f2-bece-0e2867536a1b)

| Runtime | Deployed IAM role ARN | Candidate environment variable | Verified Secrets Manager ARN | Current version |
| --- | --- | --- | --- | --- |
| Resolver | `arn:aws:iam::788082721267:role/fiducia360-prod-pilot-membership-resolver` | `PILOT_MONGO_READER_SECRET` | `arn:aws:secretsmanager:us-east-1:788082721267:secret:fiducia360/production/pilot-membership/resolver-oSWAFB` | `fiducia360-docdb-pilot-resolver-20261228-v1` |
| Invitation and role writer | `arn:aws:iam::788082721267:role/fiducia360-prod-pilot-membership-writer` | `PILOT_MONGO_WRITER_SECRET` | `arn:aws:secretsmanager:us-east-1:788082721267:secret:fiducia360/production/pilot-membership/writer-ZZX9XG` | `fiducia360-docdb-pilot-writer-20261228-v1` |
| Staff account provisioner | `arn:aws:iam::788082721267:role/fiducia360-prod-pilot-account-provisioner` | `PILOT_MONGO_PROVISIONER_SECRET` | `arn:aws:secretsmanager:us-east-1:788082721267:secret:fiducia360/production/pilot-membership/provisioner-vdb5nM` | `fiducia360-docdb-pilot-provisioner-20261228-v1` |

AWS verification found one version per secret with only the `AWSCURRENT`
label. The `AWSPENDING` labels were removed. Each secret contains its
matching username, a dedicated password, and the database name `veritas`.
All three entries use `alias/aws/secretsmanager`.

Each role grants `secretsmanager:GetSecretValue` on its exact secret ARN
only through `vpce-018e746480afdacdc`. The endpoint policy matches the same
role and secret. AWS verified that each deployed pilot Lambda uses its
matching role and secret binding.
[DocumentDB collection-scoped roles](https://docs.aws.amazon.com/documentdb/latest/devguide/role_based_access_control.html)

#### Production pilot Lambda authentication verification

On December 28, 2026 UTC, change set
`pilot-documentdb-functions-review-20261228t050503` reached `EXECUTE_COMPLETE`.
Stack `fiducia360-production-pilot-documentdb-functions` reached
`CREATE_COMPLETE` with three private Lambdas and their three CloudWatch log
groups. The deployed code checksum, IAM roles, secret bindings, and VPC
settings matched the reviewed configuration. Existing production services
were unchanged. [CloudFormation pilot Lambda stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-documentdb-functions%2F483bb720-027c-11f2-a34d-0ee21cd397ed)

Each direct verification invocation negotiated TLS 1.3 on the private
DocumentDB connection, verified the certificate and hostname, and rejected
an untrusted CA. Each Lambda read its assigned current secret through
`vpce-018e746480afdacdc`, was denied the other two pilot secrets, and
authenticated through `admin` to query `veritas`. The functions ran
read-only checks by direct invocation.

| Pilot Lambda | Verified `AWSCURRENT` version | Reads allowed in `veritas` | Reads denied in `veritas` |
| --- | --- | --- | --- |
| `fiducia360-prod-pilot-membership-resolver` | `fiducia360-docdb-pilot-resolver-20261228-v1` | `accounts`, `users` | `analystInvitations` |
| `fiducia360-prod-pilot-membership-writer` | `fiducia360-docdb-pilot-writer-20261228-v1` | `accounts`, `users`, `analystInvitations` | `fiducia360PilotAuthenticationCheck` |
| `fiducia360-prod-pilot-account-provisioner` | `fiducia360-docdb-pilot-provisioner-20261228-v1` | `accounts` | `users`, `analystInvitations` |

#### Production workspace resource verification

Change set `pilot-workspace-review-20261227t020645` finished with all eight
additions in `CREATE_COMPLETE` on stack `fiducia360-production-pilot-workspace`.
The additions include the S3 bucket policy. Existing production services
and DocumentDB were unchanged.
[CloudFormation stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-workspace%2F30678a30-019a-11f2-a688-0affc6cc64e1)

| Resource | Verified AWS finding |
| --- | --- |
| Existing production hosting | The Fiducia360 Amplify app and `WebALB` are in account `788082721267`, region `us-east-1`. |
| DynamoDB | `arn:aws:dynamodb:us-east-1:788082721267:table/fiducia360-production-pilot-workspace` is `ACTIVE` with `accountId` as the partition key and `recordKey` as the sort key. On-demand billing, encryption with `alias/aws/dynamodb`, deletion protection, and 35-day point-in-time recovery were verified. |
| S3 | `arn:aws:s3:::fiducia360-prod-pilot-documents-788082721267-us-east-1` is private in `us-east-1`. All public access blocks, bucket-owner-enforced ownership, versioning, TLS-only access, default SSE-KMS with the dedicated key, and S3 Bucket Keys were verified. |
| KMS | `arn:aws:kms:us-east-1:788082721267:key/0667a28c-614b-44fe-a5f7-cbb7abc5cda8` is enabled. `alias/fiducia360-production-pilot-documents` resolves to that key, and automatic rotation is enabled. |
| Secrets Manager | The [resolver, writer, and provisioner entries](#approved-production-membership-secret-layout) each have one verified `AWSCURRENT` version. |
| DocumentDB | The encrypted cluster `docdb-2025-07-17-18-51-07` is the approved production membership target. The three diagnostic Lambdas passed [live TLS, authentication, and collection read checks](#production-pilot-lambda-authentication-verification). The private write candidate verified [DocumentDB writes, account isolation, and cleanup](#production-documentdb-write-and-account-isolation-rehearsal). |

#### Private DocumentDB TLS verification

On December 27, 2026 UTC, a temporary verifier in the private pre-release
subnet `subnet-073ddfc3a888f85be` in VPC `vpc-0f2735e674ffda242` reached
`docdb-2025-07-17-18-51-07.cluster-cirsyg08y5te.us-east-1.docdb.amazonaws.com`
on port `27017`. It negotiated TLS 1.3 and verified the cluster hostname and
AWS certificate chain. The verifier used no database credentials and issued
no database queries. The verifier and its deployment ZIP were removed.
Existing production services and DocumentDB were unchanged.

#### Approved DocumentDB target and private network

Calvin Eric approved `docdb-2025-07-17-18-51-07` for production membership.
Change set `pilot-documentdb-network-review-20261227t040848` deployed the approved
network in VPC `vpc-0f2735e674ffda242` in account `788082721267`, region
`us-east-1`. Stack `fiducia360-production-pilot-documentdb-network` reached
`CREATE_COMPLETE` with all ten additions verified.
[CloudFormation network stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-documentdb-network%2F3d331520-01ab-11f2-a88c-12ffd8049241)

| Component | Verified deployment |
| --- | --- |
| Private subnets | `subnet-0829553e6b003284c` (`172.31.255.160/27`, `us-east-1a`) and `subnet-06489cb3f923dd00e` (`172.31.255.192/27`, `us-east-1b`). Both use VPC-local-only route table `rtb-0eb0b04bd5764d848` and have public IP assignment disabled. |
| Security groups | Runtime `sg-0e42f9e46584a834f` allows outbound TCP `27017` to the database group and TCP `443` to endpoint group `sg-03f460a9a022a9539`. The endpoint group accepts HTTPS only from the runtime group. |
| DocumentDB ingress | `sgr-07d263a0ae4a53d73` allows TCP `27017` on `mongo` (`sg-0a466756cc1593e99`) only from the pilot runtime group. Existing database rules and attachments were preserved, and the cluster remained available. |
| Secrets Manager endpoint | Interface endpoint `vpce-018e746480afdacdc` is `available` with a private interface in each subnet. Private DNS is disabled. Set `PILOT_MONGO_SECRETS_ENDPOINT` to `https://vpce-018e746480afdacdc-y1xfv2s6.secretsmanager.us-east-1.vpce.amazonaws.com`. The endpoint policy limits each deployed runtime role to reading its matching secret ARN. |

The private pilot endpoint remained available, and the runtime ingress rule
was preserved after the temporary DBA relay was removed.

#### Approved DocumentDB provisioning plan

| Decision | Verified result |
| --- | --- |
| Production DBA and sign-in | Calvin Eric authenticated through private Session Manager. The preflight confirmed the expected cluster, its primary writer, DBA privileges, and zero user or role name collisions. |
| Secrets Manager owner | Calvin Eric owns storage and rotation of the three pilot service credentials. The [verified secret versions](#approved-production-membership-secret-layout) are current. |
| Private DBA access | Change set `pilot-documentdb-dba-review-20261228t015933` deployed the temporary relay in `subnet-0829553e6b003284c` (`us-east-1a`) with dedicated Session Manager endpoints and database ingress. |
| Provisioning window | Calvin moved the scheduled window to immediate execution. Provisioning took place on December 28, 2026 UTC. |
| Backup | The encrypted manual snapshot `fiducia360-pilot-dba-prechange-20261228t023145` was verified `available` before provisioning and was retained. The existing continuous backup has one day of retention. |

The temporary stack `fiducia360-production-pilot-documentdb-dba` reached
`DELETE_COMPLETE` after provisioning. AWS verified deletion of all ten
resources, including termination of relay `i-03c04000e19e040f1` and removal
of the temporary database ingress rule `sgr-05468fb116f525e9c` and Session
Manager endpoints `vpce-073e9fe92f9ac19ae` and `vpce-0f24f5cf075b790e1`.
The cluster, permanent pilot endpoint, encrypted snapshot, and all three
current secret versions remained available.

Under the approved rollback plan, Calvin Eric would revoke the provisioned
access as DBA. Restore to a separate cluster if recovery requires the
snapshot.

#### Pre-release DocumentDB write and account isolation rehearsal

On December 28, 2026 UTC, Harbor A and Cedar B passed run
`f360-dbverify-20261228-01` on the isolated `fiducia360-pre-release-pilot`
DocumentDB 8.0 cluster. The rehearsal used a disposable database with the
approved resolver, writer, and provisioner grants. The provisioner created
both accounts. The writer created and updated fixture users, invitations,
and analyst grants. All 26 expected database permission denials passed.

The 85 application checks covered first-admin and analyst signup, read-only
restrictions, revoked sessions, account switching, and cross-account denials
for teams, groups, claims, file URL access, and contracts. The app used a
private simulated inbox and fixture storage adapters. The switcher received
admin permissions in Harbor A and read-only permissions in Cedar B.

Cleanup removed two accounts, five users, and four invitations. A separate
invocation confirmed zero remaining test collections or principals and
required no further deletions. The temporary CloudFormation stack reached
`DELETE_COMPLETE`. Its Lambda, IAM role, CloudWatch log group, and three code
object versions were verified removed. The production DocumentDB 5.0
rehearsal is recorded below.

#### Production DocumentDB schema preflight

Calvin's final read-only Compass preflight passed on the intended
production DocumentDB primary. It verified authenticated DBA access,
the three exact pilot grants, fixture cleanup privileges, and the
unique `users.email` index. It also verified that `veritas.analystInvitations`
exists with the approved ascending `accountId_1` index, matching the
pre-release writer bootstrap. All required collections were present.
The proposed account IDs, client IDs, user emails, and invitation keys
had zero collisions, and every preflight check returned a result.

[Pre-release writer bootstrap](bootstrapPilotMembershipWriter.cjs)

#### Production DocumentDB write and account isolation rehearsal

On December 28, 2026 UTC, the private candidate ran
`f360-dbverify-20261228-01` against `veritas` on DocumentDB 5.0
(`docdb-2025-07-17-18-51-07`). Before invoking the runner on stack
`fiducia360-production-pilot-write-candidate`, the preflight verified its
pinned artifact, private DBA access, zero fixture collisions, and an encrypted
point-in-time recovery point at 14:47:33 UTC. The run started at 14:51:53 UTC.
The authorized write cutoff was 15:48:23 UTC.

| Check | Verified result |
| --- | --- |
| Production writes and grants | The provisioner created Harbor A and Cedar B. The writer persisted four invitations and their redemptions, the users, and the analyst role updates, revocations, and restorations. All 26 expected database permission denials passed. The final audit verified 2 accounts, 5 users, 4 accepted invitations, and 0 probe rows. |
| Live account isolation | Each account's resolver roster contained only its own administrator and analyst. Each user's grant and client mapping matched their account. Both directions rejected lookups using the other account's user ID. |
| Active-account behavior | The isolated application exercised admin and read-only permissions and cross-account denials in both directions for team, group, claim, file URL, and contract routes. The runner omitted the generated password at the shared-user setup step. A follow-up invocation of the same private writer and resolver verified the shared-user write and sign-in. The five remaining application checks passed with that verified profile, including Harbor operator access, Cedar read-only access, and denial of Harbor access while Cedar was active. |
| Cleanup | CloudFormation reported `DELETE_COMPLETE` for the temporary write candidate. After Calvin's explicit cleanup approval, Compass deleted the exact 2 accounts, 5 users, and 4 invitations. An independent read-only verification at 19:24:37 UTC returned zero accounts, users, invitations, and probes. |

The private candidate used live DocumentDB for membership and an in-process
application harness with a simulated inbox and fixture workspace, claims,
file URL, and contract adapters. The follow-up hosted review exercised
the approved workspace and document stores. Existing production services
and customer data were unchanged.
[Private rehearsal checklist](README.md#production-documentdb-write-and-account-isolation-rehearsal)

#### Hosted Harbor A and Cedar B Chrome isolation and cleanup

The approved hosted run `f360-hosted-20261228-01` started on December 28,
2026 UTC under change set `hosted-pilot-review-now-20261228t203620`.
A separate HTTPS origin served the pinned frontend and API on the same
origin. The private workers used production DocumentDB. The workspace
and document routes used the two synthetic DynamoDB partitions and private
S3 prefixes scoped to the approved KMS key. Existing production routing
and services were unchanged.

| Check | Result |
| --- | --- |
| Membership and teams | The live API created both accounts and redeemed all four first-admin and analyst invitations through the operator-only test inbox. Wrong-account redemption, replay, out-of-scope role changes, and reader invites were denied. Chrome verified sign-in, each admin's own roster and controls, and both analysts' read-only access. |
| Employer Groups, claims, and documents | Chrome verified each account saw its own group, linked synthetic claim, and linked document. Both analysts downloaded their own document. Each download matched its fixture checksum. Peer account list, link, and download requests were denied in the API checks. |
| Switching and no-account access | Chrome verified the dual-account user's Harbor operator and Cedar reader roles when switching and returning. The no-account user could open Contract Portal from the menu and a direct link. Account contract data returned HTTP `403`. |
| Contract Portal | The Chrome requests returned only the active account's synthetic contract. The fixture response omitted `appliesTo`. The renderer calls `record.appliesTo.toLowerCase()`, so the table failed for both accounts. The contract-visibility API checks passed. [Table renderer](https://github.com/cericVeritas/veritas-dashboard/blob/f9f76019883bc881ee3ba076d6374f13f23ce49f/src/pages/ContractPortal.js#L480) |
| Cleanup | The temporary stack reached `DELETE_COMPLETE`. Independent checks confirmed zero remaining DynamoDB rows, S3 object versions, or delete markers after removal of eight workspace rows and two document versions. Compass deleted the two approved accounts, five users, and four invitations. The independent DocumentDB read at 21:15:27 UTC confirmed zero fixture and probe records. |

The hosted review used synthetic claim and contract records and a simulated
inbox. Live pricing, claim processing and delivery, rate writes, and production
mail delivery still need verification on the final artifact.
[Hosted review checklist](README.md#hosted-harbor-a-and-cedar-b-chrome-isolation-and-cleanup)

#### Contract Portal fixture fix and local Chrome retest

The revised hosted fixture bundle supplies `appliesTo` for both records and
returns the canonical `contractId` and display rate fields. All five
candidate regression tests passed. Chrome verified the revised ZIP on an
isolated local host using only synthetic identities.

| Account | Rendered row | Account isolation |
| --- | --- | --- |
| Harbor A | One Member contract at $125.05. | Cedar B's row was absent. A direct request for Cedar B's contract returned HTTP `404`. |
| Cedar B | One Provider contract at 165% of billed charges. | Harbor A's row was absent. A direct request for Harbor A's contract returned HTTP `404`. |

Neither table raised a rendering error. The revised `candidate-applies-to.zip`
has SHA-256 `7f9678c2744f011baceb22547c09c100f5ecb02ddb5d690f176ef2f4120bff45`. The original approved bundle remains available for
comparison. The same revised bundle passed the hosted retest below.
[Local Chrome evidence](README.md#contract-portal-fixture-fix-and-local-chrome-retest)

#### Hosted Contract Portal retest and cleanup

On December 28, 2026 UTC, change set
`hosted-contract-compass-20261228t221532` deployed the revised ZIP to the
temporary same-origin review. The hosted fixture response included the
canonical contract ID, `appliesTo`, and rate fields. The two analyst
sessions ran in Chrome `159.0.8154.59`.

| Account | Rendered contract | Account isolation |
| --- | --- | --- |
| Harbor A | One Member contract at $125.05. | Own contract returned HTTP `200`. Cedar B's row was absent, and its contract returned HTTP `404`. |
| Cedar B | One Provider contract at 165% of billed charges. | Own contract returned HTTP `200`. Harbor A's row was absent, and its contract returned HTTP `404`. |

Both analyst views had zero rate-editing controls and zero page errors.
Using the existing MongoDB Compass session connected to the approved
DocumentDB primary, cleanup matched and removed two accounts, four users,
and four invitations. A fresh Compass check found zero accounts, users,
invitations, or probe records for the run. The two scoped DynamoDB partitions
and S3 prefixes had zero rows, object versions, or delete markers.
CloudFormation confirmed deletion of all 16 temporary resources. Existing
production services and customer data were unchanged.

The hosted review exercised synthetic contracts and test-inbox signup.
[Hosted checklist evidence](README.md#hosted-contract-portal-retest-and-cleanup)

#### Production Contract Portal storage and IAM

AWS verified the deployment on December 29, 2026 at 02:27 UTC. Change set
`contract-portal-storage-review-20261229t021634z` created seven resources in
stack `fiducia360-production-contract-portal` in account `788082721267`,
region `us-east-1`. The stack reached `CREATE_COMPLETE`.

| Table | Partition key | Sort key |
| --- | --- | --- |
| `fiducia360-production-contract-portal-registry` | `clientId` (string) | `contractId` (string) |
| `fiducia360-production-contract-portal-history` | `contractKey` (string, `clientId#contractId`) | `revision` (number) |

Both tables are active with on-demand capacity, AWS-managed KMS encryption
through `alias/aws/dynamodb`, 35-day point-in-time recovery (PITR), and
deletion protection. The reviewed stack template retains both tables on
removal or replacement.

| Verified IAM role | Claims client | ARN |
| --- | --- | --- |
| `PilotAContractReader` | `f360-pilot-a` | `arn:aws:iam::788082721267:role/fiducia360-production-contract-PilotAContractReader-VyWcha46ISkP` |
| `PilotAContractWriter` | `f360-pilot-a` | `arn:aws:iam::788082721267:role/fiducia360-production-contract-PilotAContractWriter-spa3604pSxJr` |
| `PilotBContractReader` | `f360-pilot-b` | `arn:aws:iam::788082721267:role/fiducia360-production-contract-PilotBContractReader-Xsha2jVRio8y` |
| `PilotBContractWriter` | `f360-pilot-b` | `arn:aws:iam::788082721267:role/fiducia360-production-contract-PilotBContractWriter-799Dj0tjNRNl` |

AWS verified the exact trust and inline policies for all four roles. Readers
can read their own registry and history. Writers can read their own registry
for revision checks and write registry and history changes in a transaction
within their own partition and history prefix.

The `PortalAssumeRolePolicy` managed policy (`v1`) matched
the reviewed policy at storage provisioning. IAM then reported zero
attachments and zero uses as a permissions boundary. The [production runtime
verification](#verified-paused-production-contract-portal-runtime) confirms its sole current attachment.

`arn:aws:iam::788082721267:policy/fiducia360-production-contract-portal-PortalAssumeRolePolicy-cwBvNXaMyyfi`

The [isolated pre-release runtime](#pre-release-contract-portal-scoped-runtime)
verified scoped role selection using its own tables and roles. The
[paused production runtime](#verified-paused-production-contract-portal-runtime) now references the
verified production tables and scoped roles.

[CloudFormation stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-contract-portal%2F4b396be0-032e-11f2-b944-0efff11cdf1b) · [Readiness checklist](README.md#production-contract-portal-storage-and-iam)

#### Pre-release Contract Portal scoped runtime

Verified December 29, 2026 at 03:06 UTC on
stack `fiducia360-pre-release-contract-scope`. The hosted portal used
`fiducia360-pre-release-contract-scope-registry` and
`fiducia360-pre-release-contract-scope-history`.
The middleware assumed the reader or writer role for the authenticated
account and operation. The base runtime role had no direct contract-table
access, and AWS verified all four isolated role policies and trust bindings.

| Synthetic account | Admin rate edit | Analyst writes | Foreign contracts and history |
| --- | --- | --- | --- |
| Harbor A | Member rate from $125.05 to $130.25. | Create, edit, and deactivate returned HTTP `403`. | Reads returned HTTP `404`. Foreign admin edit and deactivate also returned HTTP `404`. |
| Cedar B | Provider rate from 165% to 170.5% of billed charges. | Create, edit, and deactivate returned HTTP `403`. | Reads returned HTTP `404`. Foreign admin edit and deactivate also returned HTTP `404`. |

Each administrator created and deactivated their own contract. Analysts
saw only their account’s rate and change history in Chrome. DynamoDB
confirmed one inactive contract and three history revisions per account,
with the correct actor, UTC timestamp, and before-and-after rate values.
Denied write requests added no history revisions. All 43 middleware tests
passed, and all 28 Chrome API requests stayed on the same origin.

The two deactivated contracts and their six history records are retained
in isolated pre-release for verification. Production table metadata matched
the baseline, and the production assume-role policy was unattached at the
end of that pre-release run.

[Isolated pre-release CloudFormation stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-pre-release-contract-scope%2F0d89bce0-0334-11f2-b4df-0affecfb5f95) · [Scoped runtime checklist](README.md#pre-release-contract-portal-scoped-runtime)

#### Verified paused production Contract Portal runtime

Verified December 29, 2026 at 03:34 UTC after executing
`contract-portal-runtime-review-20261229t032618z`. The stack reached
`CREATE_COMPLETE` for all three resources. AWS reported
`fiducia360-production-contract-runtime-web` as `Active`.

| Verification | Result |
| --- | --- |
| Lambda checksum | AWS `CodeSha256` matched the approved package. SHA-256 `e7e4d6bf9e0bcda9db8363c0c1d3810bef2ba629f8cd3d0771538650559c9329`. The package is pinned to S3 object version `WS35mCgfYbZdB1kpm5bMUETtbC0NY0z2`. |
| DynamoDB bindings | `CONTRACT_TABLE` points to `fiducia360-production-contract-portal-registry`. `CONTRACT_HISTORY_TABLE` points to `fiducia360-production-contract-portal-history`. |
| Scoped IAM roles | The Lambda configuration contains the exact reader and writer ARNs for `f360-pilot-a` and `f360-pilot-b` recorded in the [storage and IAM verification](#production-contract-portal-storage-and-iam). |
| Managed policy | `PortalAssumeRolePolicy` is still version `v1`. Its sole attachment is `fiducia360-production-portal-runtime`. |
| Initial invocation state | Reserved concurrency was `0`. AWS found no function URL, invocation policy, or event source mapping at this stage. |

The later [same-origin pilot deployment](#deployed-production-pilot-signup)
bound the published resolver and signing secret. The [subsequent production
rehearsal](#production-contract-portal-rehearsal) verified account-scoped role
selection, isolation, and transactional change history. The restored portal
has an empty account map and keeps contract writes and claims intake disabled.

[Production runtime CloudFormation stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-contract-runtime%2Fa0f67e20-0337-11f2-ad19-0affcf19a597) · [Runtime readiness checks](README.md#verified-paused-production-contract-portal-runtime)

#### Published production membership resolver

CloudFormation finished `membership-resolver-review-20261229t034859z` at 03:54 UTC
on December 29, 2026 with `UPDATE_COMPLETE`.

| Verification | Result |
| --- | --- |
| Qualified Lambda ARN | `arn:aws:lambda:us-east-1:788082721267:function:fiducia360-prod-pilot-membership-resolver:1` |
| Verified artifact | Lambda `CodeSha256` matched `GADD5s8bnayUucm3lKVBIpYw+Gfy4eV9ulxkI98tQJk=` (base64 SHA-256) for the approved S3 object version `C.6RrgsuH7ihDCMURjZQ3mPYJRJ2avr1`. |
| Read-only secret binding | The role `fiducia360-prod-pilot-membership-resolver` can retrieve `arn:aws:secretsmanager:us-east-1:788082721267:secret:fiducia360/production/pilot-membership/resolver-oSWAFB` through `vpce-018e746480afdacdc`. The resolver read `AWSCURRENT`, verified as `fiducia360-docdb-pilot-resolver-20261228-v1`. |
| Private TLS read | A direct invocation of version `1` authenticated to `docdb-2025-07-17-18-51-07` and queried `veritas.users` over private, certificate-validated TLS. The synthetic identity returned an empty lookup, and an unmapped account returned an empty team roster. The smoke test made zero DocumentDB writes. |

At resolver publication, the writer and provisioner retained their prior
revisions. The [active pilot portal](#deployed-production-pilot-signup) now
invokes resolver version `1` and has verified accountless sign-in. The
[production rehearsal](#production-contract-portal-rehearsal) verified
routed access for both synthetic accounts using resolver version `2` before
restoring the pilot's version `1` binding.

[Resolver CloudFormation change set](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/changesets/changes?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-documentdb-functions%2F483bb720-027c-11f2-a34d-0ee21cd397ed&changeSetId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3AchangeSet%2Fmembership-resolver-review-20261229t034859z%2Fbcf2d41d-7c56-4917-be91-a859ce004b41) · [Resolver readiness checks](README.md#published-production-membership-resolver)

#### Deployed production pilot signup

On December 29, 2026, CloudFormation published the private signup writer
before routing the same-origin portal at [pilot.fiducia360.io](https://pilot.fiducia360.io).
Both stacks reached `UPDATE_COMPLETE`. The legacy Node API stayed healthy,
and its ALB routing and Amplify `dev` job `5` were unchanged.

| Binding | Verified production value |
| --- | --- |
| Signup writer | `arn:aws:lambda:us-east-1:788082721267:function:fiducia360-prod-pilot-membership-writer:1`. AWS `CodeSha256` matched `CjGrry7vrSq9gQYFtxxcw5CQn+ZWIL/Y6+yT3im0pAI=`. |
| DocumentDB and secret | The writer used certificate-validated private TLS to `docdb-2025-07-17-18-51-07` and `AWSCURRENT` on `fiducia360/production/pilot-membership/writer-ZZX9XG`. Compass confirmed that the unique `veritas.users.email_1` index was ready. |
| Routed portal | `arn:aws:lambda:us-east-1:788082721267:function:fiducia360-production-contract-runtime-web:2`. AWS `CodeSha256` matched `BUjz1BXK6P7aY3oCdxG1rKqBczpbpeJHmpJeYsPSmxc=`. API Gateway routes to version `2`. Portal version `1` is retained for rollback. |
| Resolver and mail | The portal retained the production signing secret and resolver version `1`. Its signup policy grants invocation of the exact writer version and `ses:SendEmail` only for the verified `notify.fiducia360.io` identity with From `invitations@notify.fiducia360.io`. |

The public signup endpoint returned HTTP `202` and created one inactive
synthetic `veritas.users` profile with `contract-portal` and no account
memberships. Sign-in returned `401` before verification. The email reached
the controlled SES inbox. Chrome opened and redeemed the delivered link,
and replay returned `400`. A duplicate signup produced no second email or
session.

After signing in, Chrome showed only Contract Portal in feature navigation.
The Contract Portal direct link opened, the Analytics direct link was
denied, and account data and rate controls were unavailable. The API
returned `403` for organization contract reads and writes, Analytics, and
Price Lookup. One synthetic profile (`6b33b4f03ef91a2443a0e31e`) remains
for audit. Local test credentials were removed.

[Writer CloudFormation change set](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/changesets/changes?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-documentdb-functions%2F483bb720-027c-11f2-a34d-0ee21cd397ed&changeSetId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3AchangeSet%2Fpilot-signup-writer-review-20261229t131529z%2Fb9161e0e-8f1d-48b1-8775-cc31ca792093) · [Portal CloudFormation change set](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/changesets/changes?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-contract-runtime%2Fa0f67e20-0337-11f2-ad19-0affcf19a597&changeSetId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3AchangeSet%2Fpilot-signup-portal-review-20261229t131529z%2F668e4a2e-9b4c-4231-9244-24b38f03bb19) · [Signup readiness checks](README.md#production-pilot-signup-verification)

#### Production Contract Portal rehearsal

On December 29, 2026, the approved rehearsal published
`fiducia360-prod-pilot-membership-resolver:2` first. Its verified artifact
matched the reviewed checksum. A private TLS query and all four DocumentDB
membership lookups passed. Each test identity resolved to one mapped account
with the expected operator or reader grant. The portal then routed to
`fiducia360-production-contract-runtime-web:3` for the synthetic window.
Portal versions `2` and `3` shared the verified `CodeSha256`
`BUjz1BXK6P7aY3oCdxG1rKqBczpbpeJHmpJeYsPSmxc=`. Contract writes were
enabled for the two rehearsal accounts. Claims intake stayed disabled.

| Check | Verified result |
| --- | --- |
| Harbor A · `f360-pilot-a` | Chrome showed the Member contract to Harbor's admin and analyst. The admin changed the fixed rate from $125.05 to $130.25 in Chrome. |
| Cedar B · `f360-pilot-b` | Chrome showed the Provider contract to Cedar's admin and analyst. The admin changed the rate from 165% to 170.50% of billed charges in Chrome. |
| Account isolation and rate permissions | Each account saw only its own contract and history. Chrome hid create, edit, and deactivate controls from both analysts. The API returned `403` for analyst mutations and foreign account switches, `404` for foreign contract and history reads and foreign admin mutations, and `409` for stale edits. Cedar's first API run received `429`. The slower retry passed. |
| Registry and change history | The API created and deactivated both contracts. DynamoDB held exactly revisions `0`, `1`, and `2` for each, recording creation, rate edit, and deactivation with the expected actor, UTC timestamp, and before-and-after values. All 24 data rows across the two browser-generated CSVs matched DynamoDB. Denied requests added zero revisions. |
| Route restoration | CloudFormation restored the same-origin route to portal version `2`, which invokes resolver version `1`. The signup writer stayed on version `1`, the account mapping returned to `{}`, and rate writes and claims intake were disabled. The Contract Portal and signup routes returned `200`. The legacy API target stayed healthy and Amplify `dev` remained on job `5`. |
| Zero fixtures after cleanup | After separate deletion approval, Compass deleted two accounts and four users from DocumentDB. A conditional DynamoDB transaction deleted two registry items and six history items. Exact account, user, contract, and history queries found zero of the 14 Harbor and Cedar fixtures on December 29 at 14:58 UTC. The separate signup smoke profile is tracked in the signup verification above. |

[Resolver version 2 publication](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/changesets/changes?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-documentdb-functions%2F483bb720-027c-11f2-a34d-0ee21cd397ed&changeSetId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3AchangeSet%2Fpilot-contract-resolver-review-20261229t140411z-v2%2Fa8977ef7-b590-4246-a3d7-ca5aac950410) ·
[Portal version 3 rehearsal](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/changesets/changes?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-contract-runtime%2Fa0f67e20-0337-11f2-ad19-0affcf19a597&changeSetId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3AchangeSet%2Fpilot-contract-activation-review-20261229t140411z%2F1c1a43c5-4a4c-4d1a-a119-98781a81980f) ·
[Portal version 2 restoration](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/changesets/changes?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-contract-runtime%2Fa0f67e20-0337-11f2-ad19-0affcf19a597&changeSetId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3AchangeSet%2Fpilot-contract-activation-restore-v2%2F4b7e4a2b-17c2-4d92-bd3c-4bb46e455a35) ·
[Readiness checks](README.md#production-contract-portal-rehearsal)

#### Portal v2 accountless go-live smoke test

After Calvin approved [pilot.fiducia360.io](https://pilot.fiducia360.io)
as the zero-user launch hostname, the controlled test passed on December 29,
2026 at 17:41 UTC. The existing same-origin route served portal version `2`,
membership resolver version `1`, and the private signup writer on version
`1`. The candidate review verified the archived portal package, the
private TLS resolver lookup, and all 25 scoped IAM simulations.

| Check | Verified result |
| --- | --- |
| Public signup | Anonymous signup returned `202` with verification required and no session. Sign-in before redemption returned `401`. |
| Email and redemption | The controlled SES inbox received one matching message from `invitations@notify.fiducia360.io` at 17:37 UTC. Chrome redeemed the delivered link, displayed confirmation, and cleared the verification fragment. Reuse returned `400`. |
| Accountless Contract Portal access | Chrome showed Contract Portal as the only feature link and opened it directly. Analytics and Employer Groups routes were denied. There was no account selector or rate control. The API returned only the `contract-portal` role and an empty account list, with no organization. Contract list, detail, history, and creation, account switching, claims, Analytics, and Price Lookup returned `403`. |
| Route and test profile | API Gateway pointed to the same qualified portal version `2` before and after the test. The account map stayed empty, contract writes and claims intake were disabled, and the legacy API stayed healthy. The synthetic user signed out. Profile `6b33efc25af4bb4ad7d05ec1` is retained for audit, and local credentials were removed. |

The recorded evidence is in `accountless-smoke-verification.json` in the
zero-user go-live review. [Readiness checks](README.md#portal-v2-accountless-go-live-smoke-test)

#### Pinned zero-user candidate rebuild

Two clean builds from the pinned `fiducia360-redesign` commits produced
matching portal, membership resolver, and signup writer ZIPs on December 29,
2026. All 39 frontend tests, 55 middleware tests, and 5 packaged signup tests
passed. The packaged same-origin and accountless session checks passed. The
rebuilt main JavaScript matched the deployed portal v2 asset byte for byte.
The frontend staging workflow completed successfully.

[Frontend `4a66f7684c03d0cffbbb047ed606e7137842f01b`](https://github.com/cericVeritas/veritas-dashboard/commit/4a66f7684c03d0cffbbb047ed606e7137842f01b) ·
[API `0466c3113347feb3c5cc44d60d0ee0caf2c7188d`](https://github.com/cericVeritas/veritas-dashboard-api/commit/0466c3113347feb3c5cc44d60d0ee0caf2c7188d)

| Rebuilt archive | SHA-256 |
| --- | --- |
| `fiducia360-portal.zip` | `1a594fa0765dc03f4095d84c3407119f5f11fb58da06082614959249a065512e` |
| `fiducia360-membership-resolver.zip` | `74fe6d1249a8a0012dc8891f1aa6eded58a0a09c99ed43a5e317533ffc784ac5` |
| `fiducia360-signup-writer.zip` | `5d0ee1d7024e2d11e766f387167d9269f17de17dc5acec085a4aa1e727da5d6d` |

These digests identify the rebuilt candidate. Production still uses the
previously published portal v2, and the restored route and rollback
artifacts keep their recorded checksums. Promotion of the rebuilt
packages requires a separate deployment review.

[Rebuild procedure](README.md#rebuild-the-zero-user-candidate) ·
[Build and test verification](README.md#verified-zero-user-candidate-rebuild)

#### Isolated pre-release zero-user deployment and rollback

The December 29, 2026 rehearsal switched the dedicated same-origin
pre-release API from portal v1 to the pinned v2 candidate and back. The
portal, resolver, and signup writer used the pinned ZIPs. A pre-release
adapter connected them to isolated Lambdas and private DocumentDB.
SES delivery was restricted to the controlled inbox.

| Check | Verified result |
| --- | --- |
| Signup and email | Anonymous signup returned `202` without issuing a session. Sign-in before verification returned `401`. The controlled inbox received the verification email. Redemption returned `200` and reuse returned `400`. |
| Accountless access | Chrome exposed only Contract Portal in feature navigation and opened its direct link. The session had zero accounts and no organization. Contract reads and writes and Analytics returned `403`. Chrome showed no account selector or rate controls. |
| Restored route | CloudFormation reached `UPDATE_COMPLETE` and routed to the original pre-release portal v1. The Lambda checksum matched `5+TWv54Lzanbg2PAwdOBC+8rpin4zT0HcVOGUFWckyk=` and the served revision matched `f9f76019883bc881ee3ba076d6374f13f23ce49f`. The Contract Portal direct link still returned `200`, and anonymous signup returned to its baseline `401`. |
| Sessions and closeout | The accountless session from v2 remained valid on v1, and a fresh accountless sign-in succeeded. The test profile was then disabled and its session returned `401`. The profile is retained for audit with zero account grants. The v2 Lambda version was retained and its API Gateway invoke permission was removed. |

Production remained on portal v2 and the legacy API target stayed healthy.
The rehearsal verifies the zero-user portal deployment and restore path.
Full-release deployment and claims workflow rollback remain open. The
[later isolated recovery rehearsal](#december-29-harbor-and-cedar-isolated-recovery-rehearsal) verified membership,
workspace rows, and linked documents. Evidence for the portal rehearsal
is recorded in `rehearsal-verification.json`.

[Isolated rehearsal stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-pre-release-zero-user-rehearsal%2F9e6447d0-03b6-11f2-8203-12ffd9e9334d) ·
[Readiness checks](README.md#isolated-pre-release-zero-user-deployment-and-rollback)

#### December 29 zero-user production preflight

Calvin Eric approved the December 29, 2026 start at 3:00 p.m. ET for
`pilot.fiducia360.io`. The review kept the 90-minute window through
4:30 p.m. ET (20:00–21:30 UTC), with the final 30 minutes reserved for
recovery. Calvin is the release owner and rollback operator. He approved
reuse of the controlled inbox from the prior portal v2 smoke test.

The read-only preflight began at 20:00:09 UTC and passed. Production
remained unchanged during that preflight.

| Check | Verified result |
| --- | --- |
| Pinned production route | API `bd5se00h92`, stage `$default`, integration `uj2rfsf`, routed `pilot.fiducia360.io` to `fiducia360-production-contract-runtime-web:2`. The live Lambda and frontend asset matched the archived release. The portal, signup, verify-email, and Contract Portal pages returned `200`. The signed-out contract API returned JSON `401`. |
| Launch safeguards | `PRODUCTION_ACCOUNT_CLIENTS={}` on portal v2 and resolver v1. Portal v2 had `CONTRACT_WRITES_ENABLED=false` and `CLAIMS_INTAKE_DISABLED=true`. The resolver v1, signup writer v1, and signing-secret bindings matched the review. |
| Rollback target | Production portal v1 was active and had permission for the exact API Gateway route. Its Lambda checksum matched the versioned S3 archive, `5+TWv54Lzanbg2PAwdOBC+8rpin4zT0HcVOGUFWckyk=`. A switch to v1 would pause signup and email-link redemption. No production rollback was performed. |
| Mail and legacy health | SES production sending, the verified sender, and the controlled inbox receipt rule were enabled. The previous verification email receipt was present. The legacy API target stayed healthy and Amplify `dev` remained on job `5`. No signup was created and no email was sent. |

Evidence is recorded in `zero-user-preflight-20261229.json`. The later
[accountless launch](#production-accountless-pilot-launch) used the same
verified v2 route.

[Production routing stack](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/stackinfo?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-contract-runtime%2Fa0f67e20-0337-11f2-ad19-0affcf19a597) · [Preflight checklist](README.md#december-29-zero-user-production-preflight)

#### December 29 hosted membership, workspace, and recovery review

The read-only review rechecked the production-configured portal v2 at
`pilot.fiducia360.io` on December 29, 2026. The live resolver v1 returned no
record for a synthetic identity over private DocumentDB TLS. The Contract
Portal direct link returned `200`. Signed-out requests to the account list,
Employer Groups, and Team Members returned JSON `401`. The prior portal v2
smoke verified accountless signup, email redemption, and Contract Portal-only
access. The portal and resolver account maps remained empty, with claims
intake and rate writes disabled.

Portal v2 is bound to the approved workspace table and document bucket.
Its deployed identity policies grant no workspace table, document object,
or KMS data-key access. Exact simulations returned `implicitDeny` for
DynamoDB get, query, and put, S3 get and put on both pilot prefixes, and
KMS generate-data-key and decrypt. The portal can invoke the pinned
resolver and public signup writer. It has no staff provisioner binding or
invoke grant, and team invitations and role changes are disabled. The
December 28 Harbor and Cedar rehearsal verified workspace permissions and
isolation using a separate archive and scoped fixture permissions.

| Store | Verified retention and recovery inputs | Follow-up identified during the review |
| --- | --- | --- |
| DynamoDB workspace | 35-day PITR is enabled. The observed restore range was December 27 at 02:53:11 UTC through December 29 at 20:11:02 UTC. Deletion protection is on and TTL is disabled. No on-demand backup was listed. | Restore to an isolated table and verify account-scoped access to the recovered records. |
| Private S3 documents | Versioning, public-access blocks, TLS-only access, SSE-KMS, and S3 Bucket Keys are enabled. No lifecycle rule, replication, Object Lock, or AWS Backup recovery point was found in `us-east-1`. | Approve document retention and backup coverage for permanently lost versions, then verify recovery of a document and its workspace link. |
| DocumentDB membership | The encrypted cluster has 1-day automated backup retention. Its latest restorable time was December 29 at 20:13:00 UTC, and the encrypted manual snapshot `fiducia360-pilot-dba-prechange-20261228t023145` was available. | Confirm the retention period and verify private restore and per-account grants in an isolated cluster. |
| Document KMS key | The approved key and alias were active with rotation enabled. CloudFormation retains the key, bucket, and table on deletion and replacement. | Name the key owner, confirm the recovery role and grant inventory, and verify decryption of a restored object. AWS denied `kms:ListGrants` during this review. |

The hosted review used read-only checks. The
[later isolated recovery rehearsal](#december-29-harbor-and-cedar-isolated-recovery-rehearsal) verified coordinated
restores of membership, workspace records, and linked documents.
Evidence for the hosted review is recorded in `hosted-workspace-verification.md`.

[Prior hosted isolation](#hosted-harbor-a-and-cedar-b-chrome-isolation-and-cleanup) ·
[Verified workspace resources](#production-workspace-resource-verification) ·
[Readiness checks](README.md#december-29-hosted-membership-workspace-and-recovery-review)

#### December 29 Harbor and Cedar isolated recovery rehearsal

Calvin Eric approved the retention and backup plan and is the document KMS
key owner and recovery owner. The approvals apply to the pilot recovery
design. Production retained its existing settings during the rehearsal.

| Store | Approved retention and backup coverage |
| --- | --- |
| DocumentDB membership | 14 days of native point-in-time recovery (PITR) and 90 days of daily encrypted AWS Backup snapshots. Take an encrypted on-demand snapshot before a planned membership migration. |
| DynamoDB workspace | Keep 35 days of native PITR and 90 days of daily AWS Backup recovery points. |
| Private S3 documents | Keep versioning, retain noncurrent versions for 90 days, and keep automatic expiry disabled for current documents. Use 35 days of continuous AWS Backup recovery and 90 days of daily snapshots in the same vault. |

Run `f360-recovery-261229203614` verified both Harbor and Cedar through
point-in-time recovery and the snapshot fallback in isolated pre-release.
Both paths restored two DocumentDB accounts, seven users, four invitation
records, and the expected indexes and grants. They recovered all six
DynamoDB workspace rows, both group-to-document links, and three S3
versions across two document keys. Both current document hashes and
Harbor's prior version matched. Backup recovery retrieved Cedar's document
after the source version was permanently deleted.

The isolated verifier ran the pinned membership and workspace handlers.
Both admins could edit their own groups, both analysts could read their
groups and documents, and analyst edits and cross-account downloads
returned `403`. Account switching and the denial of revoked access passed.
The point-in-time checkpoint at 21:35:58 UTC was 9 minutes 42 seconds
before the simulated fault. Full verification finished 8 minutes 12
seconds after the fault, following backup initialization and staging.

Both CloudFormation stacks reached `DELETE_COMPLETE`. The inventory found
zero rehearsal stores, recovery points, workers, or network interfaces.
Cleanup removed ten object versions and delete markers, stopped a
follow-on S3 backup job, and verified removal of the vault. AWS disabled
the three temporary KMS keys and scheduled their deletion for January 5,
2027. Production remained on portal v2 with an empty account map and
disabled rate writes and intake. Its DocumentDB retention remained one
day, workspace PITR remained 35 days, and the document bucket retained
versioning.

The isolated recovery rehearsal is complete. Evidence is recorded under
`f360-recovery-261229203614` in `rehearsal-results.md`,
`restore-evidence.json`, and `cleanup-evidence.json`. The
[production backup verification](#december-30-production-backup-verification)
below records the later deployment and remaining recovery checks.

[Hosted production findings](#december-29-hosted-membership-workspace-and-recovery-review) ·
[Readiness checks](README.md#december-29-harbor-and-cedar-isolated-recovery-rehearsal)

#### December 30 production backup verification

The approved workspace backup stack and DocumentDB retention change
completed in `us-east-1`. The follow-up change set
`pilot-s3-backup-metrics-review-20261230t040940z` added
`cloudwatch:GetMetricData` in that Region to the scoped backup role.
The deployed backup and restore role policies and the KMS key policies
matched the reviewed configuration. CloudTrail confirmed the vault grant.
The production portal still routed to version 2.

| Check | Verified evidence | Open verification |
| --- | --- | --- |
| S3 snapshot | Job `320823b4-d478-4fd0-be82-7ed214badc0c` completed at 04:45:13 UTC on December 30, 2026. The recovery point uses the pilot vault's customer-managed KMS key, has 90-day retention, and expires March 30, 2027. AWS returned restore metadata for the point. | Production restore and document decryption remain part of scoped recovery verification. |
| S3 continuous recovery | The first continuous point `continuous:fiducia360-prod-pilot-documents-788082721267-04b55b8d` was available after the regular schedules were restored. It uses the vault's customer-managed key and has 35-day retention. At 23:07:49 UTC on December 30, AWS reported a restorable range of 22:12:19–22:52:49 UTC on December 30, 2026. | Verify scoped restore access and document decryption. |
| DynamoDB primary snapshots | Native PITR remains 35 days. The first scheduled snapshot completed at 05:32:26 UTC on December 30, 2026, with 90-day retention. AWS Backup reports the same AWS-managed source table key on both the scheduled and on-demand primary recovery points. | Resolve the primary snapshot key discrepancy with AWS or record approval to use the verified copies as the recovery path. |
| DynamoDB backup copies | The first scheduled copy completed at 22:15:03 UTC on December 30, 2026, in `fiducia360-production-pilot-dynamodb-copies`. Its recovery point reports the approved customer-managed key `3584b076-3d5a-4733-b231-8fb982ca7f14` and 90-day retention through March 30, 2027 at 21:32 UTC. The earlier on-demand copy also used the approved key. | Verify scoped restore access and record the recovery path decision. |
| DocumentDB membership | Native backup retention is 14 days. The first encrypted snapshot completed with 90-day retention and the expected source key. | Scoped production restore verification remains open. |

The first scheduled DynamoDB job `85CF1B2D-9EC7-D46F-C65E-8C0D1B212C33`
ran under `DailyDatabaseSnapshots` and created recovery point
`8e8195a8-23b8-3a22-8e64-eca3163851d8`. AWS Backup reports that point as
encrypted with `alias/aws/dynamodb` (key
`1a46876f-765a-446b-92b9-ee7e715d1a49`). The primary backup vault is
configured with customer-managed key `3584b076-3d5a-4733-b231-8fb982ca7f14`.
CloudTrail recorded the advanced `StartAwsBackupJob` call for the earlier
on-demand backup.

Change set `pilot-dynamodb-daily-copy-review-20261230t200023z` deployed
the table-only plan and dedicated destination vault. The rule
`DailyWorkspaceSnapshotAndCopy` starts each day at 05:00 UTC with a
60-minute start window. The first on-demand copy job
`32d8f66c-f2dc-4d2e-8ec4-879273ba9d63` created recovery point
`de4669ad-0466-4e16-96d5-6bbebaf0617f`. The first scheduled copy job
`1D7560B2-0C0D-59C1-1B30-58E10051B762` ran under the same rule and
created recovery point `57ed73d4-d1b5-4825-b5ce-166158e32ac4`.

One early run of all four rules completed on December 30. The start windows
for DocumentDB, DynamoDB, and S3 continuous opened at 21:32 UTC. The periodic
S3 snapshot window opened at 22:37 UTC and the job completed at 23:04:51 UTC.
CloudFormation restored the original template, the live rules matched the
times below, and the production portal stayed on version 2.

| Backup | Restored daily start (UTC) |
| --- | ---: |
| S3 continuous | 01:00 |
| DocumentDB snapshot | 05:00 |
| DynamoDB snapshot and copy | 05:00 |
| S3 daily snapshot | 06:00 |

The execution evidence is recorded in
`production-backup-execution-evidence.json` and
`s3-backup-followup-evidence.json` in the production backup review package,
`first-copy-verification.json` in the DynamoDB daily copy review package,
and `verification-evidence.json` under `backup-early-run-20261230t212319z`.
AWS denied direct KMS grant enumeration during verification. Calvin Eric
owns the document key and recovery decisions.

[Readiness checks](README.md#december-30-production-backup-verification)

#### Production accountless pilot launch

Calvin Eric approved the accountless launch on December 31, 2026.
It went live at 23:49 UTC on the existing
[pilot.fiducia360.io](https://pilot.fiducia360.io) route to the reviewed
portal v2. The launch preflight verified the public browser asset,
resolver v1, signup writer v1, empty account maps, disabled rate writes
and claims intake, signed-out contract authorization, the qualified v1
fallback, and healthy legacy API targets.

The deployed v2 baseline serves public signup, email verification, and
Contract Portal for verified accountless users. The release configuration
at launch had empty customer account maps and lacked the revised
provisioning and workspace bindings. Calvin approved deferring production
restore and decryption verification, security sign-off, and legacy SMTP
credential revocation for the accountless pilot only. The items remain
open for the broader release. The launch used the existing deployment,
with no production routing, configuration, or data changes.
[Readiness checklist and verification](README.md#production-accountless-pilot-go-live)

#### Customer workflow access

Visitors who complete public email verification can open Contract Portal
without a customer account. An invitation grants membership in the
inviting account and the roles attached to that membership. The redesign
uses the active account and its grants to authorize customer workflows.
An account analyst has the page roles granted for that account and an
operator can perform the writes their roles permit. Staff provisioning
uses its own approved identity and account slots.
[Authorization and deployment checks](README.md#customer-workflow-authorization)

#### Isolated pre-release role and invitation rehearsal

The same-origin rehearsal deployed frontend `e1504a3` and API `f647ec5`
to `fiducia360-pre-release-role-access-270101`. In Chrome, a visitor
redeemed a verification email, signed in without an account, and could
open Contract Portal only. The Employer Groups direct link was denied.

The designated staff fixture created Harbor and Cedar and issued both
first-admin invitations. SES delivered both emails to the controlled
pre-release inbox. Each admin redeemed their link, signed in to the
inviting account, and created an employer group. DynamoDB confirmed
one group in each separate account partition. Harbor's analyst redeemed
the email sent from Team Members, could view Harbor's group, and had
only Harbor in the account selector. Editing and team administration
controls were absent, and the staff onboarding direct link was denied.

These checks used synthetic accounts and pre-release storage and mail.
Production routing was verified on portal v2 after the rehearsal.
[Chrome evidence and verification scope](README.md#isolated-pre-release-role-and-invitation-rehearsal)

#### Private production role-based access candidate

CloudFormation executed `production-role-access-review-7f383815` on
`fiducia360-production-pilot-documentdb-functions` in `us-east-1`.
The stack reached `UPDATE_COMPLETE`. All four qualified Lambda versions
are active and match the approved package checksum.
[CloudFormation change set](https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacks/changesets/changes?stackId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3Astack%2Ffiducia360-production-pilot-documentdb-functions%2F483bb720-027c-11f2-a34d-0ee21cd397ed&changeSetId=arn%3Aaws%3Acloudformation%3Aus-east-1%3A788082721267%3AchangeSet%2Fproduction-role-access-review-7f383815%2F8d1bfd5d-46f9-4567-a32d-c5a517c5632f)

| Binding | Published Lambda version |
| --- | --- |
| Membership resolver | `fiducia360-prod-pilot-membership-resolver:3` |
| Account invitation and role writer | `fiducia360-prod-pilot-membership-writer:2` |
| Staff account provisioner | `fiducia360-prod-pilot-account-provisioner:1` |
| Private review portal | `fiducia360-production-pilot-documentdb-functions-role-review:1` |

Read-only probes exercised DocumentDB operations over private TLS for the
resolver, writer, and provisioner. Each worker uses its own secret through
the approved private endpoint. The IAM-invoked portal has a separate signing
key and invokes those exact worker versions and the existing visitor signup
writer v1. Its deployed policy scopes DynamoDB to the two Harbor and Cedar
test partitions, S3 to their document prefixes, KMS use to that bucket
through S3, and SES to the verified sender and four controlled inboxes.
Probes confirmed denial for an unauthorized writer operation, an unauthorized
provisioner identity, and unauthenticated workspace access.

The public pilot still routes to `fiducia360-production-contract-runtime-web:2`
with its original checksum. Signup and Contract Portal returned HTTP `200`.
The signed-out contracts API returned `401`.
[Public pilot](https://pilot.fiducia360.io) ·
[Verification details](README.md#private-production-role-based-access-candidate)

#### Pending production resource confirmations

- [ ] Approve a synthetic write and cleanup window and name the cleanup
  operator. Confirm fixture keys are clear before testing staff provisioning,
  SES delivery and redemption, admin writes, analyst denials, account
  switching, and group and document isolation. Remove the exact test records
  and verify zero remain after approved cleanup.
  [Private candidate verification](#private-production-role-based-access-candidate) ·
  [Pre-release Chrome results](#isolated-pre-release-role-and-invitation-rehearsal)
- [ ] Review a separate public cutover after confirming Calvin's production
  staff user ID, customer account IDs, client mappings, and mailboxes.
  Pin the final runtime versions and verify invitation and session
  lifecycle, role changes, and authorization across the final customer
  data paths. Preserve the existing portal v2 rollback target.
  [Customer activation checks](README.md#customer-pilot-activation-checks)
- [x] Record Calvin's accountless go-live decision and verify the production
  route and safeguards. The recorded deferrals apply only to this pilot.
  [Accountless launch](#production-accountless-pilot-launch) ·
  [Customer activation checks](README.md#customer-pilot-activation-checks)
- [ ] Resolve the primary DynamoDB snapshot key discrepancy or record
  approval to use the verified copies as the recovery path. Confirm scoped
  production recovery access, including the document-key grant inventory
  and restore decryption authority. Calvin Eric owns recovery decisions.
  [Production backup verification](#december-30-production-backup-verification)
- [ ] Complete production security sign-off. Calvin Eric accepted security
  ownership and approved the retention plan on December 31, 2026. Preserve
  the raw journal and Compass evidence in place while access, exports, and
  any preservation hold are reviewed. Review raw evidence by January 30,
  2027. Keep the sanitized record under the incident schedule or for
  12 months from closure if no schedule applies.
  [Security review evidence](README.md#production-security-incident-follow-up)
  - The AWS inventory found no direct snapshots or AWS Backup recovery
    points for the legacy API host and its current volume. A named
    read-only host session is still needed to verify journal readers,
    retention, forwarding, and exports. Assign and record the disposition
    of the unencrypted root volume.
  - The December 29 Compass captures remain in the local Codex transcript.
    The current file permissions are verified, the connected Business profile
    shows no current shared links, and the thread has no local project
    assignment. Historical reader and export records remain unverified.
- [ ] Complete the legacy SMTP cutover and confirm revocation of the
  previous credential.
- [ ] Verify production-configured Price Lookup, audit inputs, and claims
  intake, pricing, and delivery.
- [ ] Verify full-release deployment and rehearse full-release rollback.
  The portal-specific restore was rehearsed in isolated pre-release.
  [Go-live blockers](README.md#release-blockers)

### Approved pilot claims routing

Calvin approved the following slot IDs and SFTP folder layout. After customer
selection and provisioning, bind each new production `veritas.accounts._id`
to its slot's client ID. Claims, files, contracts, submission listing, and
Analytics use the same server-side mapping from the active account.

| Configuration | Customer pilot A | Customer pilot B |
| --- | --- | --- |
| Approved `clientId` | `f360-pilot-a` | `f360-pilot-b` |
| Profile key in the production registry | `config/clients/f360-pilot-a.json` | `config/clients/f360-pilot-b.json` |
| SFTP intake | `/fiducia360/f360-pilot-a/inbox` | `/fiducia360/f360-pilot-b/inbox` |
| SFTP original archive | `/fiducia360/f360-pilot-a/archive` | `/fiducia360/f360-pilot-b/archive` |
| SFTP outbound | `/fiducia360/f360-pilot-a/outbound` | `/fiducia360/f360-pilot-b/outbound` |
| `expect999` | Pending partner confirmation | Pending partner confirmation |

Each pilot uses a scoped transfer connection. After safe staging, the
engine moves the original to that client's SFTP archive. The client's
outbound folder receives the returned 837, the exception report when
generated, and the 999 when the partner expects one.

- [ ] **Customers.** Confirm the customer TPA and business owner for each slot.
- [ ] **Registry.** Confirm the authoritative production AWS account, region,
  and claims-engine stack or S3 registry bucket.
- [ ] **SFTP endpoints.** Confirm each partner's endpoint and Secrets Manager
  connection reference. Verify that the connection can use the approved
  intake, archive, and outbound paths.
- [ ] **999 preferences.** Confirm whether each partner expects a 999 and set
  `expect999` in its profile.

Rehearse both production-configured routes with synthetic 837s before
enabling customer processing. Verify the account-to-client mapping,
original archive, each expected artifact, and access from both accounts.
[Customer activation checks](README.md#customer-pilot-activation-checks)

### Verified pre-release claims mappings

The deployed middleware mapped the two synthetic onboarding accounts as
shown below. Each client partition contained seeded archive and outbound
objects. The active intake rule routed the separate A/B workflow fixtures.

| Synthetic account | Isolated account ID | Deployed pre-release `clientId` |
| --- | --- | --- |
| Harbor Benefits TPA | `974f533bcfc362932747819f` | `onboard-harbor-inbox-mxwro0oa` |
| Cedar Claims TPA | `2e8ada89824b9108180ad08b` | `onboard-cedar-inbox-mxwro0oa` |

For `fiducia-prerelease-a` and `fiducia-prerelease-b`, the read-only check
confirmed versioned objects in `intake/<clientId>/`, successful workflow
executions, originals in `archive/<clientId>/`, and each 837, 999, and
exception report in its assigned S3 outbound prefix.
[Isolated 837 workflow evidence](README.md#pre-release-837-pricing-reconciliation-and-delivery)

The registry inventory across 17 enabled regions in the connected AWS
account found one staging and one pre-release claims workflow in `us-east-1`. The checked `veritas-claims-evidium` bucket showed zero
profiles under `config/clients/`. Customer routing awaits confirmation of
the production registry and endpoints.

## Account-aware pre-release configuration

| Setting | Approved setup |
| --- | --- |
| Frontend and API | Use the tested redesign source pins below on an isolated pre-release origin with same-origin `/api/*` routing. Use the `pre-release` session realm and its own signing key. The existing hosted pre-release build uses employer-group membership. Implement and verify account-aware membership and routing before a production-aligned pilot. |
| Accounts and data | Start with two synthetic accounts and distinct synthetic claims and document partitions in the isolated environment. Use the test-account IDs above as verification evidence. Activate customer pilot routing after the approved account memberships and verified client assignments are in place. |
| Synthetic TPA administrator | Grant the account-scoped operator role and the page grants `dashboard`, `audit-and-reprice`, `map-view`, `analytics`, `contract-portal`, `employer-group`, `data-feed`, and `settings` on the approved test account. |
| Synthetic read-only analyst | Grant the account-scoped reader role and the page grants `dashboard`, `audit-and-reprice`, `analytics`, `contract-portal`, and `employer-group`. Verify denied rate changes, uploads, invitations, and group link writes. |
| Verification | Exercise switching with differing grants, direct links, invitations to an approved test mailbox, and cross-account denial for claims, files, contracts, and group links. Keep customer intake, outbound delivery, and production writes disabled during the isolated rehearsal. |

## Hosted pre-release verification

The [isolated Employer Groups preview](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/organizations)
uses a dedicated session directory, signing key, transaction index, contract
registry, and private artifact bucket. Synthetic TPA A maps to
`fiducia-prerelease-a` and Synthetic TPA B maps to `fiducia-prerelease-b`.
The pilot credentials are stored in AWS Secrets Manager under
`fiducia360-pre-release-accounts/`.

Hosted verification resolved the direct route and switched an administrator
from A to read-only access in B and back. The two admins created employer
groups and linked a claim and document in each account. Read-only sessions
could read and download their account's files. Group, rate, claim-link, and
document writes were denied for readers. Cross-account claim and document
access was denied in both directions. Downloaded documents and 837s matched
the synthetic files byte for byte, and each dashboard showed its own totals.

That onboarding rehearsal used seeded claim results. The
[pre-release routing verification](#verified-pre-release-claims-mappings)
records the separate A/B workflow checks. Enabling live customer routes
requires the [customer activation approvals](README.md#customer-pilot-activation-checks).

## Production code reference

| Area | What the legacy code does |
| --- | --- |
| Account and switcher | `AccountModel` stores account settings, including markup. `UserModel.accountId` is an array of account references. The layout loads those accounts and passes the selected account into employer-group and invite requests. |
| Employer groups | The Employer Group page opens `/organizations`, lists records for the selected account, and creates and edits groups. The legacy API stores each group in `veritas.employerGroup` with an `accountId`. The create form writes its count to `teamMemberCount`. Present that business field as **Lives** and keep it separate from the count of signed-in analysts. |
| Team and invites | The Employer Group page has Employer Groups and Invites views. The separate `/team` page shows a roster and group invites using `user.organization._id`. The invitation flow emails a signup link and records the intended role and `accountId` array. |
| Claims and documents | Legacy file records can carry `accountIdSelected`, while claim records reference an `organization`. The account and group relationships need to be verified when connecting legacy records to the claims engine. |

[Legacy frontend Employers page](https://github.com/cericVeritas/veritas-dashboard/blob/765e26ae88341e2cffd7aadfa67290b01b89c9b1/src/pages/Organizations.js) ·
[Legacy Account model](https://github.com/cericVeritas/veritas-dashboard-api/blob/92c41910248546b48b7fd95d56eb0d4de608b71f/models/AccountModel.js) ·
[Legacy employer-group model](https://github.com/cericVeritas/veritas-dashboard-api/blob/92c41910248546b48b7fd95d56eb0d4de608b71f/models/OrganizationModel.js) ·
[Legacy invitation controller](https://github.com/cericVeritas/veritas-dashboard-api/blob/92c41910248546b48b7fd95d56eb0d4de608b71f/controllers/InviteController.js)

Before the account workspace staging changes, the redesigned React checkout
kept `/organizations` behind a global `superadmin` check. Its Lambda returned
an empty list for `GET /api/account/all`, and the MongoDB membership lookup
used `employerGroup._users` and `_admins` without resolving account memberships. The account switcher,
group administration, and team permissions need account-scoped API support
before the pilot. The legacy invitation and group CRUD handlers also need
account authorization review before reuse.

## Earlier pilot mapping evidence

The local sample links both known employer groups to the same account.

| Local sample group | `employerGroup._id` | Owning local account | Verified synthetic staging client |
| --- | --- | --- | --- |
| Veritas | `68acc0fa9316414331798dcc` | Connexure, `697e2a0a53cbd36f53fbf64e` | `f360-mxevyqmc-a` |
| Adroit Solutions LLC | `68acc0269316414331798dc6` | Connexure, `697e2a0a53cbd36f53fbf64e` | `f360-mxevyqmc-b` |

The two staging clients have separate `config/clients/<clientId>.json`
entries. The hosted pre-release tests validated the current group-scoped
candidate. A production isolation test needs two distinct TPA accounts.

The December 18 read-only production check verified TLS and read access to
`veritas.users` and `veritas.employerGroup`. It returned zero matches for
the two sample group IDs and searched group names. See the later
[production account verification](#production-verification-on-december-20-2026-et)
for the production test records and registry findings.

For the approved `accounts._id` values, verify their authorized
`users.accountId[]` memberships, employer groups, and claims-engine client
partition or partitions. Each partition must resolve
to a single account. Middleware, submission listing, contracts, and Analytics
must use the same ownership mapping. Store or resolve the employer-group ID
as a dimension within the owning account for documents, claims, and filters.
The Analytics group value read from the 837 subscriber segment needs a verified
association before using it to link a claim to an employer-group record.

## Employer Group workspace and access

- **Employer Groups** displays employer name and lives for the active
  account. An authorized account administrator can create and manage groups.
  A group detail page shows its documents and claims within that account.
- **Team Members** displays the active account's team and pending invites.
  An authorized account administrator can invite analysts by email and manage
  their access and assigned roles for that account. Acceptance verifies the
  invitee and grants the server-recorded account and roles. An invite to an
  existing user adds the authorized membership to that user's profile.
- **Account switcher** lists accounts returned by the authenticated API.
  Use the configured default when the user still has access. On every scoped
  request, validate the active account and current membership on the server.
  Switching accounts refreshes records and effective permissions before
  rendering the next account's views.
- **Page roles** retain `dashboard`, `audit-and-reprice`, `map-view`,
  `analytics`, `contract-portal`, `data-feed`, and `settings`. Add a
  proposed `employer-group` page role. Account administration authority
  governs create, invite, membership, and role changes within the active
  account. Verify the member's role and admin grants for each account,
  including users who administer one account and read another.
- **Sign-in without an account** still issues a session and grants default
  Contract Portal page access. Account records and write actions require
  an active, authorized account.

In the stated onboarding example, DBA is the TPA account. User A is its
onboarded administrator. User A accepts the emailed signup invite, signs
in to DBA, creates Adroit Solutions LLC with 10 lives, and invites analysts
into DBA. Each analyst receives the account access and roles recorded in
the approved invitation.

## Routing and runtime configuration

On December 18, production-facing Amplify branch `dev` in app
`d14ehiegu4hr4c` was serving job `5`. The frontend referenced
`https://veritasallies.net`, and the production HTTPS listener on
`WebALB` forwarded `/api/*` to the healthy legacy `Node` target on
port `4444`. Production direct links for `/contract` and
`/claims/submissions` followed redirects and ended at HTTP `404`.

The separate production pilot HTTPS origin serves SPA page routes and
same-origin `/api/*` requests at [pilot.fiducia360.io](https://pilot.fiducia360.io).
The [deployed pilot signup](#deployed-production-pilot-signup) verified
email redemption, accountless sign-in, and scoped Contract Portal access
while the production Amplify and ALB routes stayed in service.
The [account-aware pre-release deployment](https://9dpr887d24.execute-api.us-east-1.amazonaws.com/organizations)
verified separate-origin hosting and two-account isolation with synthetic
records. The [hosted production-configured review](#hosted-harbor-a-and-cedar-b-chrome-isolation-and-cleanup)
verified those routes against the approved stores, including default
Contract Portal access without an account and denial of account data.
The [hosted Contract Portal retest](#hosted-contract-portal-retest-and-cleanup)
verified the corrected response and both directions of contract isolation.
The [production rehearsal](#production-contract-portal-rehearsal) verified
scoped rate changes and history on portal version `3` and restored version
`2` with an empty account map. The [accountless smoke test](#portal-v2-accountless-go-live-smoke-test)
then passed through the existing route at the approved zero-user launch hostname.

The [pinned zero-user candidate rebuild](#pinned-zero-user-candidate-rebuild)
verified the frontend and middleware source and ZIPs. The
[isolated rollback rehearsal](#isolated-pre-release-zero-user-deployment-and-rollback)
verified the portal restore path. Pin the remaining full-release workspace
bindings and claims workflow configuration. Use the
hosted review to verify the intended release artifact and origin. Include the corrected
Contract Portal response, the [verified table and IAM bindings](#production-contract-portal-storage-and-iam),
and live claims and invitation routes in that verification.
[Pending production resource confirmations](#pending-production-resource-confirmations)

## First customer pilot onboarding plan

Production may be released with zero users onboarded. When customer
activation is approved, create two new `veritas.accounts` records.
Account1 and Evidium remain production test records. Each customer starts
with one TPA administrator and one read-only analyst.

### Approval and verification

| Decision | Confirmation needed before onboarding |
| --- | --- |
| Customer accounts | Customer TPA name and business owner for each slot. Both workspaces are approved to start empty. |
| Workspace resources | Both synthetic accounts passed hosted membership and workspace isolation checks with the approved stores. Cleanup was verified at zero. Verify the final release bindings and close the remaining resource controls. [Resource confirmations](#pending-production-resource-confirmations) |
| User assignments | One administrator and one analyst per account, each identified by verified work email or existing production `users._id`, plus the default account for shared users |
| Provisioning and sign-in | Verify Calvin Eric's production staff access. Confirm the production invitation sender, sending region, expiry, and the pilot signup and API origin. |
| Claims engine | Confirm the production registry, each SFTP endpoint and connection reference, and the 999 preference for each partner. Use the [approved client IDs and folder layout](#approved-pilot-claims-routing). |

Record the decisions in the [account approval tables](#production-account-configuration-for-approval)
and rehearse the full sequence with synthetic accounts and inboxes on the
production-configured candidate before creating live customer records or
sending invitations.

### Provisioning and invitation sequence

Use the [approved membership model](#approved-membership-and-provisioning)
to resolve account authority from the selected grant. Keep legacy
`users.roles[]` outside account authorization.

1. **Create the account records.** Calvin Eric creates
   one record per approved customer and records the generated `accounts._id`
   alongside its business owner. Verify that each new account's workspace
   partition and document prefix are empty and that it has zero claim
   submissions.
2. **Register and verify routing.** The claims-engine owner assigns each
   new account its approved production `clientId` and records the registry
   configuration reference and version. Verify both client IDs resolve to
   distinct customer partitions and their configured destinations. The
   middleware resolves the client from the active account's server-side
   mapping. Use that ownership check for submission intake, claim and
   file reads, contracts, Analytics, and employer group links. Complete
   each account's smoke checks and routing approvals before using its
   production connection for live claims.
3. **Bootstrap the first administrator.** Calvin Eric issues
   a single-use, expiring signup link for the named administrator of each
   account. Both administrator and analyst invitations passed in isolated
   pre-release. Recheck delivery from the approved production pilot sender
   on the production-configured candidate before sending customer invites.
   On redemption, verify the invited identity,
   then activate the account-scoped administrator grant from the invitation.
   For an existing user, attach the grant to the verified user record and
   preserve their other account grants. Record issuance and redemption
   with the actor, account, and timestamp.
4. **Invite the analyst.** After verifying access to the correct account,
   each TPA administrator sends the approved analyst a signup link from
   Team Members. Redemption activates that account's read-only grant.
   Confirm the invitation expires and a redeemed link cannot be reused.
   Apply the [approved page and operation grants](#user-memberships-and-page-roles)
   to each membership. If the same user is approved for both accounts,
   store two grants and set the approved default. Re-evaluate roles when
   the active account changes.
5. **Verify both accounts before enabling customer processing.** Check the
   menus and direct links for both roles in each account. Confirm the admin
   can create an employer group and manage team access, and the analyst can
   view authorized data and download files while write requests are denied.
   For an approved dual-account user, switch accounts and confirm that
   roles and data follow the selected account. Use synthetic 837s in the
   candidate to verify submissions, claim and file ownership, delivery of
   the returned 837, any expected 999, and the exception report for a held
   claim. Confirm Analytics totals for each mapping.
   Check cross-account requests for claims, files, contracts, employer
   groups, and team records. Verify that a user with no account can open
   Contract Portal and receives no account data. Record results per account
   before routing live customer claims or making live rate changes.

Handle changes to a user's access through their account grants and
outstanding invitations. Keep the account's records and audit history
for reconciliation. Use the [rollback checklist](README.md#rollback)
for changes to hosting or API routing. Customer approvals are tracked in
the [activation checks](README.md#customer-pilot-activation-checks).
