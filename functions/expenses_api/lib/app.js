'use strict';
const rules = require('./rules');
const { createExpenses } = require('./expenses');
const { AppError } = require('./errors');

const MAX_BODY_BYTES = 16 * 1024;

function createHandler({ connect, config, now, log = console }) {
  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local');
      const parts = url.pathname.split('/').filter(Boolean);
      const catalyst = connect(req);
      // Every route needs a signed-in user. There is no public route.
      const user = await catalyst.getUser();
      const route = `${req.method} /${parts.map((p, i) => (parts[0] === 'expenses' && i === 1 ? ':key' : p)).join('/')}`;

      if (route === 'GET /me') {
        return send(res, 200, {
          name: user.name,
          isManager: rules.isManager(user, config),
          currency: config.currency,
          digits: config.digits,
          categories: config.categories,
        });
      }

      const expenses = createExpenses({ store: await catalyst.getStore(), config, now, log });
      switch (route) {
        case 'GET /expenses':
          return send(res, 200, await expenses.list(user, Object.fromEntries(url.searchParams)));
        case 'POST /expenses': {
          const { created, expense } = await expenses.submit(user, await readJson(req));
          return send(res, created ? 201 : 200, expense);
        }
        case 'GET /expenses/:key':
          return send(res, 200, await expenses.get(user, parts[1]));
        case 'POST /expenses/:key/decision':
          return send(res, 200, await expenses.decide(user, parts[1], await readJson(req)));
        case 'POST /expenses/:key/withdraw':
          return send(res, 200, await expenses.withdraw(user, parts[1], await readJson(req)));
        default:
          throw new AppError(404, 'not_found', 'No such route');
      }
    } catch (err) {
      if (err instanceof AppError) return send(res, err.status, { error: err.code, message: err.message, ...err.details });
      // The SDK rejects with plain objects, so there may be no stack. Never send this to the caller.
      log.error(`expenses_api failed: ${err && (err.statusCode || '')} ${err && (err.code || '')} ${err && err.message}`);
      return send(res, 500, { error: 'server_error', message: 'Something went wrong. It is safe to try again.' });
    }
  };
}

async function readJson(req) {
  // A form on another site cannot send this content type without a CORS preflight.
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    throw new AppError(415, 'not_json', 'Send Content-Type: application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new AppError(413, 'too_large', 'Body is too large');
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AppError(400, 'invalid_json', 'Body is not valid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError(400, 'invalid_json', 'Body must be a JSON object');
  return body;
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

module.exports = { createHandler };
