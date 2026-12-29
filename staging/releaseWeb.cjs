const { handler: api } = require('./handler.cjs');
const { handler: site } = require('./previewSite.cjs');

exports.handler = (event, context) => {
  const path = event.rawPath;
  return path === '/api' || path?.startsWith('/api/')
    ? api(event, context)
    : site(event, context);
};
