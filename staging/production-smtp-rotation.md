# Fiducia360 production SMTP rotation

**Approval pending.** This proposal replaces legacy invitation delivery with
Amazon SES through an IAM role and revokes the previous Outlook SMTP credential.
The proposed change is limited to invitation mail and its configuration.

## Where the old credential remains

| Evidence | Finding |
| --- | --- |
| Last verified production API and rollback bundle | The documented deployed revision is `56cb40fcc9c0425a1bd9652a4a0e3cc29b5ce5c7`. Its checked-out `services/mailer.js` embeds the previous credential and supplies it to Nodemailer for `smtp-mail.outlook.com:587`. The checksummed rollback bundle points to the same revision and retains the credential. |
| Active mail call in that revision | The admin-only legacy `POST /api/invite` route calls `InviteController.create`, which writes the invitation and sends it through that mailer. The other references reviewed are imports or commented-out send calls. |
| Current production routing | The `WebALB` HTTPS `/api/*` rule still forwards to one healthy `Node` target, `i-0edf7cce588ea0a0f:4444`. The instance has no IAM instance profile and did not appear as a Systems Manager managed node in the read-only inventory. |
| Current source scan | The exact previous value matched only `services/mailer.js` in the production hotfix checkout. It had no matches in the reviewed tracked source and configuration files of the API redesign, React frontend, and Java claims engine checkouts. The previous value remains in the older API revision and its copies. |
| Runtime and provider evidence still needed | The current service checkout and recent successful Microsoft SMTP authentication remain unverified. Automatic approval review blocked a check of an unapproved local private-key file. ALB access logging was disabled. Have the designated production operator verify the live service revision and file match using an approved read-only session. Ask the Microsoft mailbox administrator to check sign-in and message-trace records and identify any additional consumers before revocation. |

[Production JWT hotfix record](README.md#production-jwt-hotfix) ·
[Legacy invitation route](https://github.com/cericVeritas/veritas-dashboard-api/blob/56cb40fcc9c0425a1bd9652a4a0e3cc29b5ce5c7/controllers/InviteController.js) ·
[Microsoft message trace](https://learn.microsoft.com/en-us/exchange/monitoring/trace-an-email-message/message-trace-modern-eac)

## Replacement verified in pre-release

On December 23, 2026 ET, the running pre-release middleware was configured to
read its approved sender and SES transport from the dedicated Secrets Manager
secret. Its existing scoped IAM role authenticated to SES. A fresh synthetic
analyst invitation arrived from the approved staging sender in the private
inbox. The emailed link opened signup and was redeemed once. The analyst
signed in with access limited to the inviting account. Replay and access to
the other account were denied. The verifier and its synthetic account records
were removed. The received message remains in the private inbox.

This rehearsal verified the role-based SES transport through the hosted
pre-release invitation route. The production legacy invitation controller
still needs a targeted SES-compatible build and a rehearsal of its existing
signup link. AWS reports that SES sending is enabled in `us-east-1`, the
account is in the sandbox, and only the staging sender and private inbox
domains are verified. Production sender verification and production sending
access are release prerequisites.

[Pre-release mail verification](README.md#pre-release-invitation-mail-secret-verification) ·
[Amazon SES production access and verified senders](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html)

## Decisions for approval

- Confirm the production From address and domain, monitored reply address,
  and authorized internal smoke mailbox. Approve production SES identity
  verification and sending access for `us-east-1`.
- Approve a mail-only hotfix based on the confirmed production revision,
  a dedicated production Secrets Manager entry for the transport and sender,
  and an EC2 role scoped to that secret and the approved SES identity.
- Name the production deployment operator, rollback owner, and Microsoft
  mailbox administrator. Approve the maintenance window and disablement of
  the previous SMTP credential after the canary passes. Resolve or migrate
  any other verified consumer with the mailbox administrator.
- Approve a fallback that pauses invitation creation while the remainder of
  the API stays available, subject to health verification on the serving target.

## Production cutover after approval

1. Verify the live `veritas-api.service` working directory, Git revision, Node
   version, port, and service wiring against the deployment record. Record
   application and load balancer health. Have the mailbox administrator
   identify the credential type and recent use and review dependencies.
2. Verify the approved production sender and production sending access in
   SES. Configure the dedicated Secrets Manager entry and scoped EC2 role.
   Check that the service can read its own secret and reach SES. Configure
   bounce and complaint monitoring for the production sender.
3. Build a narrow mail-only hotfix and a separate rollback artifact from
   the verified production baseline. Both must preserve the JWT and database
   log-redaction fixes and exclude the embedded SMTP credential. Test the
   hotfix's legacy invitation controller and existing signup URL against the
   isolated SES setup. Verify delivery, signup, replay rejection, and scope.
   Rehearse the mail-disabled rollback and record both artifact digests.
4. At cutover pause new invitation creation and allow in-flight sends to
   finish. Record pending invitations so a retry cannot create duplicate
   deliveries. Activate the approved hotfix and production secret reference
   on the serving API. Preserve the current JWT signing key, database
   configuration, and existing signup origin.
5. Verify the expected build and healthy ALB target, fresh sign-in, and an
   authenticated permitted read. Send one invitation to the approved
   internal smoke mailbox. Confirm SES acceptance, inbox delivery, working
   signup, replay rejection, and the intended access scope. Check new logs
   for secret, token, and signup-link redaction.
6. Have the mailbox administrator revoke or rotate the previous credential
   and record provider-side confirmation that it is disabled. Confirm the
   replacement path stays healthy, then reopen invitations. Monitor send
   failures, bounces, and complaints. Review repository history and retained
   bundles with the security owner following revocation.

[SES access control](https://docs.aws.amazon.com/ses/latest/dg/control-user-access.html) ·
[GitHub guidance on exposed credentials](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)

## Rollback

- A failed send, missing inbox delivery, failed signup, incorrect account
  scope, sensitive log output, or unhealthy target stops the cutover. Pause
  invite creation and preserve sanitized delivery IDs and status evidence.
- For a mail-only failure, keep verified healthy API functions serving with
  invitation creation paused. If the API build itself regresses, restore the
  rehearsed mail-disabled artifact and service wiring. Keep the current JWT
  key and database configuration. The existing `56cb40f` bundle is evidence
  and a build input because it contains the embedded SMTP credential.
- Confirm the ALB target is healthy and existing sign-in and authorized reads
  work. Leave invitations paused until an approved configuration or corrected
  build passes the delivery and signup canary. Keep the previous credential
  revoked once the mailbox administrator confirms disablement.
