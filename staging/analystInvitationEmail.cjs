const SIMULATOR = /^success(?:\+fiducia360-[a-z0-9-]{1,40})?@simulator\.amazonses\.com$/;

function createAnalystInvitationEmail({ from, portalOrigin, send, staging = true }) {
  const portal = new URL(portalOrigin);
  if (portal.protocol !== 'https:' || portal.origin !== portalOrigin) {
    throw new Error('Invitation mail requires an HTTPS origin.');
  }

  const product = staging ? 'Fiducia360 staging' : 'Fiducia360';
  return async ({ email, accountId, accountName, token, expiresAt, role }) => {
    const title = role === 'operator' ? 'administrator' : 'analyst';
    const recipientRole = role === 'operator' ? 'an administrator' : 'an analyst';
    const signup = new URL('/accept-invitation', portal);
    signup.hash = new URLSearchParams({ account: accountId, token }).toString();
    const signupUrl = signup.toString();
    const message = await send({
      FromEmailAddress: from,
      Destination: { ToAddresses: [email] },
      Content: { Simple: {
        Subject: { Data: 'Your ' + product + ' ' + title + ' invitation', Charset: 'UTF-8' },
        Body: { Text: { Data: [
          'You have been invited to join ' + accountName + ' as ' + recipientRole + ' in ' + product + '.',
          '',
          'Accept your invitation: ' + signupUrl,
          '',
          'Use this email address when you sign up. This link expires at ' + new Date(expiresAt).toUTCString() + '.',
        ].join('\n'), Charset: 'UTF-8' } },
      } },
    });
    if (!message?.MessageId) throw new Error('Invitation email was not accepted.');
    return {
      messageId: message.MessageId,
      // The SES simulator does not expose an inbox. Only its controlled test addresses get this link back.
      ...(staging && SIMULATOR.test(email) ? { simulatorSignupUrl: signupUrl } : {}),
    };
  };
}

module.exports = { createAnalystInvitationEmail };
