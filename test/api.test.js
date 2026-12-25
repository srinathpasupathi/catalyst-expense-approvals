'use strict';
// The real handler and the real @zcatalyst packages, against a fake Catalyst API.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createFakeCatalyst, catalystHeaders } = require('../dev/fake-catalyst');
const { TABLES, USERS } = require('../dev/fixtures');
const { createHandler } = require('../functions/expenses_api/lib/app');
const { readConfig } = require('../functions/expenses_api/lib/rules');

const STORE = require.resolve('../functions/expenses_api/lib/store');
const logged = [];
let fake;
let server;
let base;

function freshStore() {
  delete require.cache[STORE];
  return require(STORE);
}

async function startApi() {
  const handler = createHandler({
    connect: freshStore().connect,
    config: readConfig({ MANAGER_ROLES: 'Manager', CURRENCY: 'USD' }),
    now: () => new Date('2026-12-25T10:00:00Z'),
    log: { error: (line) => logged.push(line) },
  });
  server = http.createServer((req, res) => {
    const user = req.headers['x-test-user'];
    Object.assign(req.headers, catalystHeaders(user));
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
}
const stopApi = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });

before(async () => {
  fake = createFakeCatalyst({ tables: structuredClone(TABLES), users: structuredClone(USERS) });
  await fake.start();
  await startApi();
});
after(async () => { await stopApi(); await fake.stop(); });
beforeEach(() => {
  fake.rows.Expenses.length = 0;
  fake.rows.ExpenseDecisions.length = 0;
  fake.log.length = 0;
  fake.intercept = async () => undefined;
  logged.length = 0;
});

async function call(user, method, path, body, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { ...(user && { 'x-test-user': user }), ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
    body: typeof body === 'string' ? body : body && JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
const draft = (change = {}) => ({
  key: crypto.randomUUID(), amount: '12.50', category: 'meals', spentOn: '2026-12-24', description: "O'Brien; <b>lunch</b>", ...change,
});
async function submitted(user = 'emma', change) {
  const body = draft(change);
  assert.equal((await call(user, 'POST', '/expenses', body)).status, 201);
  return body.key;
}
const isDecision = ({ method, path: p }) => method === 'POST' && p === '/table/ExpenseDecisions/row';
const isQueueUpdate = ({ path: p, body }) => p === '/query' && body.query.startsWith('UPDATE Expenses');
const decide = (user, key, decision, reason = 'ok') => call(user, 'POST', `/expenses/${key}/decision`, { decision, reason });
// Holds back the inserts that decide an expense until `count` of them are waiting.
function holdDecisions(count) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let waiting = 0;
  fake.intercept = async (request) => {
    if (isDecision(request)) {
      if (++waiting >= count) release();
      await gate;
    }
  };
}

test('every route needs a signed-in user', async () => {
  const key = crypto.randomUUID();
  for (const [method, path, body] of [
    ['GET', '/me'], ['GET', '/expenses'], ['POST', '/expenses', draft()], ['GET', `/expenses/${key}`],
    ['POST', `/expenses/${key}/decision`, { decision: 'approved' }], ['POST', `/expenses/${key}/withdraw`, {}],
  ]) {
    assert.equal((await call(null, method, path, body)).status, 401, `${method} ${path}`);
  }
  assert.equal(fake.log.length, 0, 'no table was touched');
});

test('an expired session is 401, an inactive account is 403', async () => {
  assert.equal((await call('nobody', 'GET', '/me')).status, 401);
  fake.users.mia.status = 'DISABLED';
  const { status } = await call('mia', 'GET', '/me');
  fake.users.mia.status = 'ACTIVE';
  assert.equal(status, 403);
});

test('identity and role come from Catalyst, not from the request', async () => {
  const body = { ...draft(), submitterId: '201', role: 'Manager', status: 'approved' };
  const { status, body: expense } = await call('emma', 'POST', '/expenses?role=Manager', body, { 'x-role': 'Manager' });
  assert.equal(status, 201);
  assert.equal(expense.submitter, 'Emma Example');
  assert.equal(expense.status, 'pending');
  assert.equal(fake.rows.Expenses[0].submitter_id, '101');
  assert.equal((await call('emma', 'GET', '/me')).body.isManager, false);
});

test('submit, approve and read back the audit trail', async () => {
  const key = await submitted();
  assert.equal((await call('mia', 'GET', '/expenses?view=queue')).body.items.length, 1);
  assert.equal((await decide('mia', key, 'approved', 'Fine')).status, 200);
  const { body } = await call('emma', 'GET', `/expenses/${key}`);
  assert.equal(body.status, 'approved');
  assert.equal(body.amountMinor, 1250);
  assert.equal(body.description, "O'Brien; <b>lunch</b>");
  assert.deepEqual(body.history.map((h) => [h.event, h.by, h.reason]), [['submitted', 'Emma Example', ''], ['approved', 'Mia Example', 'Fine']]);
  assert.equal((await call('mia', 'GET', '/expenses?view=queue')).body.items.length, 0);
});

test('employees cannot decide or see the queue', async () => {
  const key = await submitted();
  assert.equal((await decide('emma', key, 'approved')).status, 403);
  assert.equal((await call('emma', 'GET', '/expenses?view=queue')).status, 403);
  assert.equal(fake.rows.ExpenseDecisions.length, 0);
});

test('a manager cannot decide their own expense, another manager can', async () => {
  const key = await submitted('mia');
  const own = await decide('mia', key, 'approved');
  assert.equal(own.status, 403);
  assert.equal(own.body.error, 'own_expense');
  assert.equal((await call('mia', 'GET', '/expenses?view=queue')).body.items[0].canDecide, false);
  assert.equal((await decide('max', key, 'approved')).status, 200);
});

test('strangers get the same 404 as for an expense that does not exist', async () => {
  const key = await submitted('mia');
  const hidden = await call('emma', 'GET', `/expenses/${key}`);
  const missing = await call('emma', 'GET', `/expenses/${crypto.randomUUID()}`);
  assert.equal(hidden.status, 404);
  assert.deepEqual(hidden, missing);
  assert.equal((await call('emma', 'POST', `/expenses/${key}/withdraw`, {})).status, 404);
  assert.equal((await call('emma', 'GET', '/expenses')).body.items.length, 0);
});

test('only the owner can withdraw, and only while pending', async () => {
  const key = await submitted();
  assert.equal((await call('mia', 'POST', `/expenses/${key}/withdraw`, {})).status, 403);
  assert.equal((await call('emma', 'POST', `/expenses/${key}/withdraw`, {})).body.status, 'withdrawn');
  assert.equal((await decide('mia', key, 'approved')).status, 409);
  const second = await submitted();
  await decide('mia', second, 'rejected', 'No receipt');
  assert.equal((await call('emma', 'POST', `/expenses/${second}/withdraw`, {})).status, 409);
});

test('a rejection without a reason changes nothing', async () => {
  const key = await submitted();
  assert.equal((await decide('mia', key, 'rejected', ' ')).status, 400);
  assert.equal(fake.rows.ExpenseDecisions.length, 0);
});

test('a second decision is refused and shows the first one', async () => {
  const key = await submitted();
  await decide('mia', key, 'approved', 'Fine');
  const second = await decide('max', key, 'rejected', 'Too much');
  assert.equal(second.status, 409);
  assert.equal(second.body.expense.status, 'approved');
  assert.equal((await decide('mia', key, 'rejected', 'Changed my mind')).status, 409);
  assert.equal((await decide('mia', key, 'approved', 'Fine')).status, 200, 'repeating the same request is harmless');
  assert.equal(fake.rows.ExpenseDecisions.length, 1);
});

test('race: approve and reject reach the database together, one wins', async () => {
  const key = await submitted();
  holdDecisions(2);
  const results = await Promise.all([decide('mia', key, 'approved'), decide('max', key, 'rejected', 'No')]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const winner = results.find((r) => r.status === 200).body;
  const loser = results.find((r) => r.status === 409).body;
  assert.equal(winner.history.length, 2);
  assert.deepEqual(loser.expense, winner, 'the loser is shown what was really decided');
  assert.deepEqual((await call('emma', 'GET', `/expenses/${key}`)).body, winner);
});

test('race: a slow decision cannot replace one that was already answered', async () => {
  const key = await submitted();
  let firstAnswered;
  const answered = new Promise((resolve) => { firstAnswered = resolve; });
  let slowIsWaiting;
  const waiting = new Promise((resolve) => { slowIsWaiting = resolve; });
  let inserts = 0;
  fake.intercept = async (request) => {
    if (isDecision(request) && ++inserts === 1) { slowIsWaiting(); await answered; }
  };
  const slow = decide('max', key, 'rejected', 'No');
  await waiting;
  assert.equal((await decide('mia', key, 'approved')).body.status, 'approved');
  firstAnswered();
  assert.equal((await slow).status, 409);
  assert.equal((await call('emma', 'GET', `/expenses/${key}`)).body.status, 'approved');
});

test('race: withdraw and approve reach the database together, one wins', async () => {
  const key = await submitted();
  holdDecisions(2);
  const results = await Promise.all([decide('mia', key, 'approved'), call('emma', 'POST', `/expenses/${key}/withdraw`, {})]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
});

test('submitting twice with one key creates one expense', async () => {
  const body = draft();
  const results = await Promise.all([1, 2, 3].map(() => call('emma', 'POST', '/expenses', body)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 201]);
  assert.equal(fake.rows.Expenses.length, 1);
});

test('a used key does not leak or overwrite another expense', async () => {
  const body = draft();
  await call('mia', 'POST', '/expenses', body);
  const other = await call('emma', 'POST', '/expenses', body);
  assert.equal(other.status, 409);
  assert.equal(JSON.stringify(other.body).includes('Mia'), false);
  assert.equal((await call('mia', 'POST', '/expenses', { ...body, amount: '99' })).status, 409);
  assert.equal(fake.rows.Expenses[0].amount_minor, '1250');
});

test('a lost answer does not turn a saved decision into an error', async () => {
  const key = await submitted();
  let sent = 0;
  // The first insert works but its answer is lost, so the SDK sends it again.
  fake.intercept = async (request) => (isDecision(request) && ++sent === 1 ? 'drop' : undefined);
  const { status, body } = await decide('mia', key, 'approved');
  assert.equal(sent, 2);
  assert.equal(status, 200);
  assert.equal(body.status, 'approved');
});

test('a lost answer does not turn a saved expense into an error', async () => {
  let sent = 0;
  fake.intercept = async ({ method, path: p }) => (method === 'POST' && p === '/table/Expenses/row' && ++sent === 1 ? 'drop' : undefined);
  assert.equal((await call('emma', 'POST', '/expenses', draft())).status, 200);
  assert.equal(sent, 2);
  assert.equal(fake.rows.Expenses.length, 1);
});

test('race: twenty decisions at once, one wins and nobody is told otherwise', async () => {
  for (let round = 0; round < 3; round++) {
    const key = await submitted();
    holdDecisions(20);
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => (
      decide(i % 2 ? 'mia' : 'max', key, i % 4 < 2 ? 'approved' : 'rejected', `reason ${i}`))));
    fake.intercept = async () => undefined;
    const won = results.filter((r) => r.status === 200);
    assert.equal(won.length, 1);
    for (const lost of results.filter((r) => r.status !== 200)) {
      assert.equal(lost.status, 409);
      assert.deepEqual(lost.body.expense, won[0].body);
    }
    assert.equal(fake.rows.ExpenseDecisions.filter((d) => d.expense_key === key).length, 1);
    assert.deepEqual((await call('emma', 'GET', `/expenses/${key}`)).body, won[0].body);
  }
});

test('the fake lets several conditional UPDATEs win', async () => {
  const key = await submitted();
  const query = `UPDATE Expenses SET queue_state = 'decided' WHERE expense_key = '${key}' AND queue_state = 'pending'`;
  const answers = await Promise.all(Array.from({ length: 5 }, () => fetch(`${fake.url}/baas/v1/project/1/query`, {
    method: 'POST', headers: { Authorization: 'Zoho-oauthtoken admin' }, body: JSON.stringify({ query }),
  }).then((r) => r.json())));
  assert.ok(answers.filter((a) => a.data.length === 1).length > 1);
});

test('a refused insert decides nothing', async () => {
  const key = await submitted();
  fake.intercept = async (request) => (isDecision(request) ? { status: 500, code: 'INTERNAL_SERVER_ERROR' } : undefined);
  assert.equal((await decide('mia', key, 'rejected', 'No')).status, 500);
  fake.intercept = async () => undefined;
  assert.equal((await call('emma', 'GET', `/expenses/${key}`)).body.status, 'pending');
  assert.equal((await decide('max', key, 'approved', 'Fine')).status, 200);
});

test('a decision counts even if the queue could not be updated, and the queue repairs itself', async () => {
  const key = await submitted();
  const open = await submitted();
  fake.intercept = async (request) => (isQueueUpdate(request) ? { status: 500, code: 'DOWN' } : undefined);
  assert.equal((await decide('mia', key, 'approved')).body.status, 'approved');
  assert.match(logged.join(), /could not update the queue/);
  assert.equal((await call('emma', 'GET', `/expenses/${key}`)).body.status, 'approved');
  assert.equal((await decide('max', key, 'rejected', 'No')).status, 409);
  fake.intercept = async () => undefined;
  assert.equal(fake.rows.Expenses.find((e) => e.expense_key === key).queue_state, 'pending');
  assert.deepEqual((await call('mia', 'GET', '/expenses?view=queue')).body.items.map((e) => e.key), [open]);
  assert.equal(fake.rows.Expenses.find((e) => e.expense_key === key).queue_state, 'decided');
});

test('repairing the queue does not skip an expense on the next page', async () => {
  const keys = [];
  for (let i = 0; i < 30; i++) keys.push(await submitted());
  fake.intercept = async (request) => (isQueueUpdate(request) ? { status: 500, code: 'DOWN' } : undefined);
  for (const key of keys.slice(0, 3)) await decide('mia', key, 'approved');
  fake.intercept = async () => undefined;
  const seen = [];
  for (let offset = 0; offset !== null;) {
    const { body } = await call('mia', 'GET', `/expenses?view=queue&offset=${offset}`);
    seen.push(...body.items.map((e) => e.key));
    offset = body.nextOffset;
  }
  assert.deepEqual(seen.sort(), keys.slice(3).sort());
});

test('an expense whose decision row was deleted by hand is not reopened', async () => {
  const key = await submitted();
  await decide('mia', key, 'approved');
  fake.rows.ExpenseDecisions.length = 0;
  assert.equal((await call('emma', 'GET', `/expenses/${key}`)).body.status, 'unknown');
  assert.equal((await decide('max', key, 'rejected', 'No')).status, 409);
});

test('free text never reaches a query', async () => {
  const key = await submitted();
  await decide('mia', key, 'rejected', "x' OR '1'='1");
  const queries = fake.log.filter((c) => c.path === '/query').map((c) => c.body.query).join('\n');
  assert.ok(queries.includes(key));
  assert.doesNotMatch(queries, / OR |Brien/);
  assert.equal((await call('emma', 'GET', `/expenses/${key}`)).body.history[1].reason, "x' OR '1'='1");
});

test('every SDK component gets the app of its own request', () => {
  // So calls run with the scope that was chosen.
  const lib = path.join(__dirname, '../functions/expenses_api/lib');
  const source = fs.readdirSync(lib).map((file) => fs.readFileSync(path.join(lib, file), 'utf8').replace(/\/\/.*$/gm, '')).join('\n');
  const created = [...source.matchAll(/new (?:Datastore|UserManagement)\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(created, ['app', 'app']);
  const inits = [...source.matchAll(/zcAuth\.init\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(inits, ["req, { scope: 'user' }", "req, { scope: 'admin' }"]);
});

test('identity is looked up with the rights of the caller, never as admin', async () => {
  await call('emma', 'GET', '/me');
  assert.deepEqual(fake.log.map((c) => [c.path, c.auth]), [['/project-user/current', 'Zoho-oauthtoken user:emma']]);
});

test('a Data Store failure is a plain 500 without details', async () => {
  fake.intercept = async ({ path }) => (path === '/table/Expenses/row' ? { status: 500, code: 'SECRET_DETAIL' } : undefined);
  const { status, body } = await call('emma', 'POST', '/expenses', draft());
  assert.equal(status, 500);
  assert.equal(JSON.stringify(body).includes('SECRET_DETAIL'), false);
  assert.match(logged.join(), /SECRET_DETAIL/);
});

test('bad requests', async () => {
  assert.equal((await call('emma', 'POST', '/expenses', '{oops')).status, 400);
  assert.equal((await call('emma', 'POST', '/expenses', '[]')).status, 400);
  assert.equal((await call('emma', 'POST', '/expenses', 'null')).status, 400);
  assert.equal((await call('emma', 'POST', '/expenses', draft(), { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await call('emma', 'POST', '/expenses', draft({ description: 'x'.repeat(20000) }))).status, 413);
  assert.equal((await call('emma', 'GET', "/expenses/x'%20OR%20'1'='1")).status, 400);
  assert.equal((await call('emma', 'GET', '/expenses?offset=1;DROP')).status, 400);
  assert.equal((await call('emma', 'GET', '/expenses?view=all')).status, 400);
  assert.equal((await call('emma', 'DELETE', '/expenses')).status, 404);
});

test('long lists come in pages without gaps', async () => {
  for (let i = 0; i < 30; i++) await submitted();
  const first = (await call('emma', 'GET', '/expenses')).body;
  const second = (await call('emma', 'GET', `/expenses?offset=${first.nextOffset}`)).body;
  assert.equal(first.items.length, 25);
  assert.equal(second.nextOffset, null);
  assert.equal(new Set([...first.items, ...second.items].map((e) => e.key)).size, 30);
});

for (const table of ['Expenses', 'ExpenseDecisions']) test(`nothing is saved when ${table}.expense_key was created without Is Unique`, async () => {
  const looseTables = structuredClone(TABLES);
  looseTables[table].expense_key.unique = false;
  const loose = createFakeCatalyst({ tables: looseTables, users: structuredClone(USERS) });
  await loose.start();
  await stopApi();
  await startApi();
  try {
    assert.equal((await call('emma', 'POST', '/expenses', draft())).status, 500);
    assert.match(logged.join(), new RegExp(`${table}\\.expense_key must exist and have "Is Unique" ticked`));
    assert.equal(loose.rows.Expenses.length, 0);
  } finally {
    await loose.stop();
    process.env.X_ZOHO_CATALYST_CONSOLE_URL = fake.url;
    await stopApi();
    await startApi();
  }
});

test('the page initialises the browser SDK before it asks who is signed in', () => {
  // Otherwise the request can go to /project/undefined/ and the page never loads.
  const source = fs.readFileSync(path.join(__dirname, '../client/app.js'), 'utf8');
  const init = source.indexOf('await zcAuth.init()');
  assert.ok(init > 0 && init < source.indexOf('zcAuth.isUserAuthenticated('));
});
