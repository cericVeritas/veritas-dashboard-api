const SIGNUP = '/api/user/signup';
const VERIFY = '/api/user/verify-email';
const unavailable = { statusCode: 503, body: { error: 'Signup is temporarily unavailable. Please try again shortly.' } };
const isPublicSignup = path => path === SIGNUP || path === VERIFY;

function parseSignupBody(event) {
  if (typeof event.body !== 'string' || event.body.length > 6000 ||
      !/^application\/json(?:\s*;|$)/i.test(event.headers?.['content-type'] ?? '')) return null;
  try {
    const body = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
    if (Buffer.byteLength(body, 'utf8') > 4096) return null;
    const input = JSON.parse(body);
    return input && typeof input === 'object' && !Array.isArray(input) ? input : null;
  } catch {
    return null;
  }
}

function createPublicSignupApi({ invoke, send, from, portalOrigin }) {
  const portal = new URL(portalOrigin);
  if (portal.protocol !== 'https:' || portal.origin !== portalOrigin || !from) {
    throw new Error('Public signup requires a configured HTTPS origin and sender.');
  }
  return async event => {
    const input = parseSignupBody(event);
    if (!input) return { statusCode: 400, body: { error: 'Invalid signup request.' } };
    const registering = event.rawPath === SIGNUP;
    if (registering && input.ic) {
      return { statusCode: 400, body: { error: 'Use the signup link from your account invitation.' } };
    }
    try {
      const result = registering
        ? await invoke({ action: 'register', input: { email: input.email, firstname: input.firstname, lastname: input.lastname } })
        : await invoke({ action: 'verify', input: { userId: input.userId, token: input.token, password: input.password } });
      if (result.status === 400) return { statusCode: 400, body: {
        error: registering ? 'Enter a valid name and email address.' : 'Check the password or request a new verification link.',
      } };
      if (registering && result.status === 202) {
        if (result.delivery) {
          const { email, userId, token } = result.delivery;
          const verification = new URL('/verify-email', portal);
          verification.hash = new URLSearchParams({ user: userId, token }).toString();
          const message = await send({
            FromEmailAddress: from,
            Destination: { ToAddresses: [email] },
            Content: { Simple: {
              Subject: { Data: 'Verify your Fiducia360 email', Charset: 'UTF-8' },
              Body: { Text: { Data: [
                'Verify your email and set your password to finish creating your Fiducia360 profile.',
                verification.toString(),
                'This link expires in 24 hours. You can ignore this email if you did not request signup.',
              ].join('\n'), Charset: 'UTF-8' } },
            } },
          });
          if (!message?.MessageId) return unavailable;
        }
        return { statusCode: 202, body: { verificationRequired: true } };
      }
      if (!registering && result.status === 200) return { statusCode: 200, body: { verified: true } };
      return unavailable;
    } catch {
      return unavailable;
    }
  };
}

module.exports = { createPublicSignupApi, isPublicSignup, signupUnavailable: unavailable };
