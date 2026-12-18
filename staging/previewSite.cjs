const { readFile } = require('node:fs/promises');
const { extname, resolve, sep } = require('node:path');

const site = resolve(__dirname, 'site');
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const baseHeaders = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
};

function response(statusCode, body, headers = {}) {
  return { statusCode, headers: { ...baseHeaders, ...headers }, body };
}

exports.handler = async event => {
  const method = event.requestContext.http.method;
  if (method !== 'GET' && method !== 'HEAD') {
    return response(405, '', { allow: 'GET, HEAD' });
  }

  let path;
  try {
    path = decodeURIComponent(event.rawPath);
  } catch {
    return response(400, '');
  }
  if (path === '/api' || path.startsWith('/api/')) return response(404, '');

  const requested = resolve(site, '.' + path);
  if (requested !== site && !requested.startsWith(site + sep)) return response(404, '');

  const isAsset = path.startsWith('/static/') || Boolean(extname(requested));
  const file = isAsset ? requested : resolve(site, 'index.html');
  try {
    const bytes = await readFile(file);
    return {
      ...response(200, method === 'HEAD' ? '' : bytes.toString('base64'), {
        'content-type': contentTypes[extname(file)] || 'application/octet-stream',
        'cache-control': /\.[a-f0-9]{8,}\./.test(file)
          ? 'public, max-age=31536000, immutable' : 'no-store',
      }),
      isBase64Encoded: method !== 'HEAD',
    };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') return response(404, '');
    return response(500, '');
  }
};
