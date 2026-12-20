# Fiducia360 production pilot proposal

**Isolated synthetic pilot approved and deployed · December 19, 2026 ET**

This proposal records the production verification and the proposed isolated
pre-release setup. The [production readiness checklist](README.md#production-readiness-checklist)
tracks the staging evidence and release gates.

## Production verification on December 19, 2026 ET

A temporary pre-release verifier used the approved private network path and
a scoped read-only credential. TLS and read access to `veritas.accounts`,
`veritas.users`, and `veritas.employerGroup` were confirmed. The production
account catalogue contained two distinct records.

| Production account record | `accounts._id` | Linked users | Linked employer groups | Page roles | Production claims-engine client |
| --- | --- | ---: | ---: | --- | --- |
| Account1 | `698c034512a93c6a01f60639` | 0 | 0 | No linked user grants | Unverified |
| Evidium | `6a5a3251c8349a1e56aac22a` | 0 | 0 | No linked user grants | Unverified |

The verifier checked `users.accountId` and `employerGroup.accountId` against
both IDs using ObjectId and legacy string references. It found zero linked
records, including scalar user memberships. The two account records are
candidates pending business-owner confirmation and membership approval.
Confirm what **Account1** represents before selecting it for a customer pilot.

The AWS inventory covered Step Functions in all 17 enabled regions in the
connected account. It found only the staging claims-engine workflow. The
known `f360-mxevyqmc-a` and `f360-mxevyqmc-b` configurations are synthetic
staging partitions. No authoritative production client assignment was
verified for either account record.

## Account-aware pre-release configuration

| Setting | Approved setup |
| --- | --- |
| Frontend and API | Use the tested redesign source pins below on an isolated pre-release origin with same-origin `/api/*` routing. Use the `pre-release` session realm and its own signing key. The existing hosted pre-release build uses employer-group membership. Implement and verify account-aware membership and routing before a production-aligned pilot. |
| Accounts and data | Start with two synthetic accounts and distinct synthetic claims and document partitions in the isolated environment. Keep the production account IDs above as approval records. Activate production-aligned routing only after recorded account memberships and verified client assignments are available. |
| Synthetic TPA administrator | Grant the account-scoped operator role and the page grants `dashboard`, `audit-and-reprice`, `map-view`, `analytics`, `contract-portal`, `employer-group`, `data-feed`, and `settings` on the approved test account. |
| Synthetic read-only analyst | Grant the account-scoped reader role and the page grants `dashboard`, `audit-and-reprice`, `analytics`, `contract-portal`, and `employer-group`. Verify denied rate changes, uploads, invitations, and group link writes. |
| Verification | Exercise switching with differing grants, direct links, invitations to an approved test mailbox, and cross-account denial for claims, files, contracts, and group links. Keep customer intake, outbound delivery, and production writes disabled during the isolated rehearsal. |

Approval requires the business owner and intended administrators and analysts
for each candidate, or two replacement production account IDs. Supply the
authoritative production claims-engine registry location and the client IDs
assigned to each approved account. Each client partition must have one owner.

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

The pilot uses seeded claim results. Customer intake and outbound delivery
are disabled. Invitation email remains a staging test. The production
account mappings and production deployment remain subject to their separate
approval.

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
the two sample group IDs and searched group names. That check preceded the
December 19 account catalogue and membership verification above. The
claims-engine and transaction stacks and the claims state machine identified in AWS account
`788082721267` in `us-east-1` serve staging. The production claims-engine
registry still needs confirmation.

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

Use a separate pilot HTTPS origin with an SPA fallback for page routes
and same-origin `/api/*` routing to the account-aware pilot middleware.
Send sign-in, token verification, account switching, Employer Group,
team, and claims or contract requests to a compatible API session realm.
Keep the production Amplify and ALB routes in service during verification.
The [hosted pre-release deployment](https://iw7jvp5gk5.execute-api.us-east-1.amazonaws.com/contract)
proved the separate-origin hosting pattern. The account-aware candidate
needs new verification.

Use the tested frontend `bc8b8339fc7a085ea571327f80571d29fe4891cd` and API
`2b11e21745a1ffada823a4a7ffb1552ee0b7c11f` as the staging source pins.
Pin the account-aware pre-release artifacts after the agreed changes. Confirm
private access to `veritas.accounts`, `veritas.users`, and
`veritas.employerGroup` with the approved read-only credential for
preflight checks. Provision any write access for invitations, membership
administration, and group changes under separate approval.

## Approval and verification

Confirm the two production pilot accounts, the claims-engine registry and
client assignments, the named administrators and analysts, and the pilot
hostname. For the first rollout, verify sign-in and account-scoped reads
before opening customer intake, delivery, or rate writes.

In staging, verify onboarding with a synthetic admin and analyst, creating
an employer group with 10 lives, accepting an invite, changing a member's
account permissions, and grouping documents and claims under the correct
employer. Confirm an account administrator can manage their own account
and a reader can view only authorized data. Switch between two accounts
with different permissions and verify that foreign group, team, claims,
file, contract, and Analytics requests are denied. Verify default Contract
Portal access for a user without an account.

The [production readiness checklist](README.md#release-blockers) tracks the
remaining release gates.
