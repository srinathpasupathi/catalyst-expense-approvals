'use strict';
// A small in-memory stand-in for the Catalyst REST calls that lib/store.js makes.
// It lets the real @zcatalyst packages run in tests and in `npm run dev`.
// It copies three behaviours seen on the real service: unique columns, LIMIT that
// counts from 1, and an UPDATE that looks for its rows first and writes a moment
// later. So of several UPDATEs with the same WHERE, more than one can "win".
// It is not proof of how the real service behaves.
const http = require('node:http');

function createFakeCatalyst({ tables, users = {} }) {
  const fake = {
    users,
    rows: {},
    log: [],
    // Tests can set this to break things: return 'drop' to do the work and lose
    // the answer, or { status, code } to refuse. May be async.
    intercept: async () => undefined,
  };
  let nextId = 1000;
  for (const name of Object.keys(tables)) fake.rows[name] = [];

  const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

  function checkRow(table, row, self) {
    for (const [column, value] of Object.entries(row)) {
      if (column === 'ROWID') continue;
      const spec = tables[table][column];
      if (!spec) throw fail(400, 'INVALID_COLUMN', `No column ${column} in ${table}`);
      if (spec.max && String(value).length > spec.max) throw fail(400, 'INVALID_INPUT', `${column} is too long`);
      if (spec.unique && fake.rows[table].some((r) => r !== self && r[column] === String(value))) {
        throw fail(409, 'DUPLICATE_VALUE', 'The value you have entered already exists. Please provide a different value.');
      }
    }
  }
  // Data Store answers with text, so the fake does too.
  const asText = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === null || v === '' ? null : String(v)]));

  function matching(table, where) {
    let rows = fake.rows[table];
    for (const part of where ? where.split(' AND ') : []) {
      const c = /^(\w+) (?:= '([^']*)'|IN \(('[^']*'(?:,'[^']*')*)\))$/.exec(part);
      if (!c || !(c[1] in tables[table])) throw fail(400, 'ZCQL_ERROR', `The fake cannot run: ${part}`);
      const wanted = c[3] ? c[3].slice(1, -1).split("','") : [c[2]];
      rows = rows.filter((r) => wanted.includes(r[c[1]]));
    }
    return [...rows];
  }

  async function query(sql) {
    const update = /^UPDATE (\w+) SET (\w+) = '([^']*)' WHERE (.+)$/.exec(sql);
    if (update && fake.rows[update[1]]) {
      const [, table, column, value, where] = update;
      const found = matching(table, where);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return found.map((row) => {
        checkRow(table, { [column]: value }, row);
        return { [table]: { ...Object.assign(row, { [column]: value }) } };
      });
    }
    const m = /^SELECT \* FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY (\w+) (ASC|DESC))?(?: LIMIT (\d+),(\d+))?$/.exec(sql);
    if (!m || !fake.rows[m[1]]) throw fail(400, 'ZCQL_ERROR', `The fake cannot run: ${sql}`);
    const [, table, where, order, direction, from = '1', limit = '300'] = m;
    if (Number(limit) > 300) throw fail(400, 'ZCQL_ERROR', 'ZCQL CANNOT HAVE MORE THAN 300 ROWS in LIMIT');
    const rows = matching(table, where);
    if (order) rows.sort((a, b) => (a[order] < b[order] ? -1 : a[order] > b[order] ? 1 : 0) * (direction === 'DESC' ? -1 : 1));
    const start = Math.max(Number(from), 1) - 1;
    return rows.slice(start, start + Number(limit)).map((r) => ({ [table]: { ...r } }));
  }

  function run(method, path, body, auth) {
    if (path === '/project-user/current') {
      const user = users[(auth.match(/^Zoho-oauthtoken user:(.+)$/) || [])[1]];
      if (!user) throw fail(401, 'NO_ACCESS', 'Not signed in');
      return user;
    }
    // Table permissions are switched off for app users, as the README asks.
    if (auth !== 'Zoho-oauthtoken admin') throw fail(401, 'NO_ACCESS', 'No permission');
    if (path === '/query' && method === 'POST') return query(body.query);
    const [, table, what, id] = /^\/table\/(\w+)\/(\w+)(?:\/(\w+))?$/.exec(path) || [];
    const rows = fake.rows[table];
    if (!rows) throw fail(404, 'INVALID_ID', 'No such table');
    if (what === 'column' && method === 'GET') {
      return Object.entries(tables[table]).map(([column_name, s]) => ({ column_name, is_unique: Boolean(s.unique) }));
    }
    if (what === 'row' && method === 'POST') {
      return body.map((row) => {
        checkRow(table, row);
        const saved = { ...asText(row), ROWID: String(nextId++) };
        rows.push(saved);
        return saved;
      });
    }
    if (what === 'row' && method === 'PATCH') {
      return body.map((row) => {
        const saved = rows.find((r) => r.ROWID === String(row.ROWID));
        if (!saved) throw fail(404, 'INVALID_ID', 'No such row');
        checkRow(table, row, saved);
        return Object.assign(saved, asText(row));
      });
    }
    if (what === 'row' && method === 'DELETE') {
      const index = rows.findIndex((r) => r.ROWID === id);
      if (index < 0) throw fail(404, 'INVALID_ID', 'No such row');
      return rows.splice(index, 1)[0];
    }
    throw fail(400, 'BAD_REQUEST', `The fake does not know ${method} ${path}`);
  }

  fake.handle = async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    const path = new URL(req.url, 'http://local').pathname.replace(/^\/baas\/v1\/project\/\w+/, '');
    const call = { method: req.method, path, body, auth: req.headers.authorization };
    fake.log.push(call);
    let status = 200;
    let answer;
    const verdict = await fake.intercept(call);
    try {
      if (verdict && verdict.status) throw fail(verdict.status, verdict.code, 'Injected failure');
      answer = { status: 'success', data: await run(req.method, path, body, req.headers.authorization || '') };
    } catch (err) {
      status = err.status || 500;
      answer = { status: 'failure', data: { error_code: err.code, message: err.message } };
    }
    if (verdict === 'drop') return req.socket.destroy();
    res.writeHead(status, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(answer));
  };

  fake.start = async () => {
    fake.server = http.createServer(fake.handle);
    await new Promise((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
    fake.url = `http://127.0.0.1:${fake.server.address().port}`;
    // The SDK reads its API address from this variable.
    process.env.X_ZOHO_CATALYST_CONSOLE_URL = fake.url;
  };
  fake.stop = () => new Promise((resolve) => {
    fake.server.closeAllConnections();
    fake.server.close(resolve);
  });
  return fake;
}

// The headers that Catalyst adds to a request before the function sees it.
function catalystHeaders(userKey) {
  return {
    'x-zc-projectid': '1',
    'x-zc-project-key': '1',
    'x-zc-environment': 'Development',
    'x-zc-project-domain': 'example.test',
    'x-zc-admin-cred-type': 'token',
    'x-zc-admin-cred-token': 'admin',
    ...(userKey
      ? { 'x-zc-user-type': 'user', 'x-zc-user-cred-type': 'token', 'x-zc-user-cred-token': `user:${userKey}` }
      : { 'x-zc-user-type': 'admin' }),
  };
}

module.exports = { createFakeCatalyst, catalystHeaders };
