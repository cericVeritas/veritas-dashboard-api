# Fiducia360 pilot DocumentDB provisioning plan

This plan covers the three approved membership roles and secret bindings
in account `788082721267`, Region `us-east-1`. The
[approved provisioning decisions](production-pilot-proposal.md#approved-documentdb-provisioning-plan)
record the private DBA path, window, and backup. The pilot credentials
await provisioning.

## Network and cluster inventory before the pilot network deployment

| Item | Verified on December 27, 2026 UTC before deployment |
| --- | --- |
| Cluster | `docdb-2025-07-17-18-51-07` is available on DocumentDB `5.0.0` in VPC `vpc-0f2735e674ffda242`. All three instances are private. TLS is enabled. Deletion protection and one day of automated backup retention are enabled. |
| Private verifier path | `subnet-073ddfc3a888f85be` (`172.31.255.224/27`, `us-east-1f`) has a VPC-local-only route table (`rtb-02222ccee15b2d249`). A prior probe using this subnet negotiated TLS 1.3 to the cluster and validated the hostname and certificate chain. |
| Other existing subnets | The six default subnets use the main route table `rtb-0651bb132e01b30e2` with an internet-gateway default route and public IPv4 assignment on launch. The verifier subnet is the only existing private subnet in this VPC. |
| DocumentDB security groups | The cluster uses `mongo` (`sg-0a466756cc1593e99`) and the VPC default group (`sg-05dd69bb2aab3a553`). AWS shows the `mongo` group attached only to the three interfaces of this cluster. The prior verifier used the default group's self-reference. A dedicated runtime group and database ingress rule are still needed. |
| Secrets Manager | `vpce-02b3d08e4df4e6940` serves the pre-release verifier in `us-east-1f`, with private DNS disabled and TCP `443` restricted to `sg-079825dd8afc00a0c`. All three production pilot secret ARNs still have zero versions. |
| Proposed subnet capacity | `172.31.255.160/27` and `172.31.255.192/27` are inside the VPC's `172.31.0.0/16` and overlap none of its seven existing subnets. `us-east-1a` (`use1-az4`) and `us-east-1b` (`use1-az6`) are available, and the Secrets Manager endpoint service supports both. |

[Verified private TLS evidence](production-pilot-proposal.md#private-documentdb-tls-verification)

## Verified production runtime network

CloudFormation deployed the two private subnets, local-only route table,
runtime and endpoint security groups, scoped DocumentDB ingress rule, and
two-AZ Secrets Manager endpoint. The earlier TLS probe verified the
pre-release verifier's route. Verify the new route from the pilot
functions after provisioning.
[Deployed network and resource IDs](production-pilot-proposal.md#approved-documentdb-target-and-private-network)

## Approved roles and bindings

Create each user and its same-named custom role in `admin`. Grant only the
listed collection actions in `veritas`, with no inherited roles. The
following ARNs all begin with
`arn:aws:secretsmanager:us-east-1:788082721267:secret:fiducia360/production/pilot-membership/`.

| Function | Approved DocumentDB user and role | Collection actions | Execution-role binding |
| --- | --- | --- | --- |
| Resolver | `fiducia360_production_pilot_membership_resolver` | `find` on `accounts` and `users` | `PILOT_MONGO_READER_SECRET` → `resolver-oSWAFB` |
| Invitation and role writer | `fiducia360_production_pilot_membership_writer` | `find` on `accounts`. `find`, `insert`, and `update` on `users` and `analystInvitations`. | `PILOT_MONGO_WRITER_SECRET` → `writer-ZZX9XG` |
| Staff account provisioner | `fiducia360_production_pilot_account_provisioner` | `find` and `insert` on `accounts` | `PILOT_MONGO_PROVISIONER_SECRET` → `provisioner-vdb5nM` |

The pilot middleware invokes only the three approved function ARNs and
does not read the database credential secrets. The functions enforce
account and operation authorization, including Calvin Eric's staff
provisioning authority. DocumentDB grants are collection-scoped.
[Approved grants and full ARNs](production-pilot-proposal.md#approved-production-membership-secret-layout) ·
[DocumentDB role-based access control](https://docs.aws.amazon.com/documentdb/latest/devguide/role_based_access_control.html)

## Owners and DBA sign-in

Calvin Eric is the production DBA. He will sign in to DocumentDB
interactively using his own DBA credentials over the approved temporary
private Session Manager path. Record the sign-in and privilege check
results without recording credential values.

Calvin also owns storage and rotation of the resolver, writer, and
provisioner service credentials in Secrets Manager.
[Approved access path and window](production-pilot-proposal.md#approved-documentdb-provisioning-plan)

## Provisioning and verification sequence

1. **Prepare the isolated candidate.** Add an explicit production-pilot
   configuration for the cluster, `veritas`, three exact secret ARNs and
   usernames, endpoint URL, and approved account and staff identities.
   Preserve the pre-release fixture restrictions. Pin
   `PILOT_MONGO_ENDPOINT` to
   `docdb-2025-07-17-18-51-07.cluster-cirsyg08y5te.us-east-1.docdb.amazonaws.com`
   and use port `27017`, `authSource=admin`, `replicaSet=rs0`, and
   `retryWrites=false`. Use the AWS CA bundle and verify the server hostname.
   Test that absent or mismatched bindings fail closed. The current
   pre-release handlers pin the synthetic database, user names, endpoint,
   secret namespace, and accounts.
   [Pre-release connection code](pilotMongoMembership.cjs#L87) ·
   [DocumentDB TLS settings](https://docs.aws.amazon.com/documentdb/latest/devguide/connect_programmatically.html)
2. **Verify the private DBA path and snapshot.** During the approved
   window, verify the temporary Session Manager path, cluster hostname,
   and CA over TLS. Confirm the encrypted manual snapshot is `available`
   and record its ID before creating the principals.
3. **Preflight the database as the approved DBA.** Calvin signs in
   directly and verifies his privileges. Inventory `accounts`, `users`,
   and `analystInvitations` and their required indexes, and check for
   collisions with all three role and user names. Review any missing
   collection or index separately. The invitation redemption transaction
   requires the collections to exist before it runs. Reconcile any existing
   user, role, or secret version before proceeding.
   [DocumentDB transaction limits](https://docs.aws.amazon.com/documentdb/latest/devguide/transactions.html)
4. **Create and bind credentials.** Calvin creates the users as DBA and
   stores their credentials as Secrets Manager owner. Generate one distinct
   password per principal. Create
   and check the custom roles, assign one to each user, and populate the
   matching secret as `AWSCURRENT` with `username`, `password`, and
   `database` (set to `veritas`). Record only resource references and version
   IDs. Before rerunning a partial deployment, reconcile database user
   state with its secret version. Attach the exact-ARN read policies and
   deploy pilot function versions with customer traffic disabled.
5. **Verify before activation.** From each runtime binding, verify private
   routing and strict TLS, retrieval of its own secret, and authentication
   with the expected role. Verify the IAM and endpoint policies deny access
   to the other two secrets. Have the DBA inspect effective database grants.
   Exercise resolver reads, invitation redemption, role changes, and staff
   account creation against an approved synthetic rehearsal dataset. Include
   read-only denial, cross-account attempts, and a repeat provisioning request
   to verify idempotency. Record results before opening any customer routes
   or sending customer invitations.

## Rollback

1. Keep the pilot routes and invitations disabled, or disable them if
   already active. Revert the pilot middleware and function bindings to the
   previous verified configuration. Leave legacy routing in service.
2. If connectivity or authorization fails during initial provisioning,
   remove the new pilot database ingress rule and revoke pilot function
   access to the three secret ARNs. Have the DBA disable or revoke the
   newly provisioned principals as warranted. Preserve the secret entries
   and audit records. The initial secrets have no previous production
   version to restore.
3. Remove only the new endpoint and network resources after the pilot
   functions release their network interfaces. Recheck legacy service
   health. If an approved rehearsal wrote records, reconcile the exact
   rehearsal IDs under the DBA's recovery procedure.

## Remaining checks and approvals

- **Provisioning preflight.** Verify Calvin's private DBA sign-in and
  privileges and confirm the approved manual snapshot is available.
  Approve any database collection or index work discovered during
  preflight separately.
- **Pilot activation.** Confirm Calvin Eric's production staff user ID,
  both customer TPAs and business owners, the first administrator and
  analyst work mailboxes, and the approved account-ID and claims-client
  bindings. The broader release gates remain on the readiness checklist.
  [Release blockers](README.md#release-blockers)
