function reply(statusCode, value) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' },
    body: JSON.stringify(value),
  };
}

exports.handler = async (event, context) => {
  const configured = Boolean(process.env.MEMBERSHIP_MONGO_SECRET && process.env.CLAIMS_ENGINE_ORGANIZATION_CLIENTS);
  const method = event.requestContext?.http?.method;
  if (method === 'GET' && event.rawPath === '/health') {
    return reply(200, { environment: 'pre-release', membershipConfigured: configured });
  }
  if (!configured) return reply(503, { error: 'Pre-release membership configuration is pending.' });
  if (method === 'POST' && /^\/api\/claims-engine\/organizations\/[^/]+\/submissions$/.test(event.rawPath)) {
    return reply(503, { error: 'Claim intake is unavailable in this pre-release environment.' });
  }
  return require('./handler.cjs').handler(event, context);
};
