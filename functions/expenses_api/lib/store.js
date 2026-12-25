'use strict';
// The only file that talks to Catalyst.
const { zcAuth, UserManagement } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');
const { AppError } = require('./errors');
const { PENDING, DECIDED } = require('./rules');

const EXPENSES = 'Expenses';
const DECISIONS = 'ExpenseDecisions';
let uniqueColumnsChecked = false;

function connect(req) {
  return { getUser: () => getUser(req), getStore: () => getStore(req) };
}

// User scope: Catalyst itself says who is calling. Nothing the browser sends in
// the body, the query or its own headers is used for identity or role.
async function getUser(req) {
  let user;
  try {
    const app = await zcAuth.init(req, { scope: 'user' });
    user = await new UserManagement(app).getCurrentUser();
  } catch (err) {
    // init throws app/AUTH_ERROR or app/INVALID_CREDENTIAL when nobody is signed in.
    const signedOut = err && (err.statusCode === 401 || ['app/AUTH_ERROR', 'app/INVALID_CREDENTIAL'].includes(err.code));
    if (!signedOut) throw err;
  }
  if (!user || !user.user_id) throw new AppError(401, 'signed_out', 'Sign in first');
  if (user.status && user.status !== 'ACTIVE') throw new AppError(403, 'inactive', 'This account is not active');
  const email = String(user.email_id || '');
  return {
    id: String(user.user_id),
    email: email.slice(0, 255),
    name: ([user.first_name, user.last_name].filter(Boolean).join(' ') || email).slice(0, 255),
    role: (user.role_details && user.role_details.role_name) || '',
  };
}

// Admin scope: the App User role has no permission on these tables, so nobody can
// go around this function with the browser SDK. The rules in rules.js are what
// protects the rows, so call getStore only after getUser has succeeded.
async function getStore(req) {
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);

  const query = async (table, zcql) => (await datastore.executeZCQLQuery(zcql)).map((row) => row[table]);

  return {
    // Without "Is Unique" a double click would create two expenses, and two
    // managers could both decide one. So refuse to write anything.
    async assertUniqueColumns() {
      if (uniqueColumnsChecked) return;
      for (const table of [EXPENSES, DECISIONS]) {
        const column = (await datastore.table(table).getAllColumns()).find((c) => c.column_name === 'expense_key');
        if (!column || String(column.is_unique) !== 'true') {
          throw new Error(`${table}.expense_key must exist and have "Is Unique" ticked`);
        }
      }
      uniqueColumnsChecked = true;
    },

    insertExpense: (e) => datastore.table(EXPENSES).insertRow({
      expense_key: e.key,
      submitter_id: e.submitterId,
      submitter_name: e.submitterName,
      submitter_email: e.submitterEmail,
      amount_minor: e.amountMinor,
      currency_code: e.currency,
      category: e.category,
      spent_on: e.spentOn,
      details: e.description,
      request_hash: e.hash,
      submitted_at: e.submittedAt,
      queue_state: e.queueState,
    }),

    async findExpense(key) {
      const rows = await query(EXPENSES, `SELECT * FROM ${EXPENSES} WHERE expense_key = ${literal(key)}`);
      return rows[0] ? toExpense(rows[0]) : undefined;
    },

    // LIMIT counts from 1: "LIMIT 1,25" gives the first 25 rows.
    async listExpenses({ submitterId, offset, limit }) {
      const where = submitterId ? `submitter_id = ${literal(submitterId)}` : `queue_state = ${literal(PENDING)}`;
      const rows = await query(EXPENSES,
        `SELECT * FROM ${EXPENSES} WHERE ${where} ORDER BY submitted_at DESC LIMIT ${Number(offset) + 1},${Number(limit)}`);
      return rows.map(toExpense);
    },

    // Takes an expense out of the queue. This does not decide anything. Everyone
    // writes the same value, so it does no harm if several requests do it.
    markDecided: (key) => query(EXPENSES,
      `UPDATE ${EXPENSES} SET queue_state = ${literal(DECIDED)} WHERE expense_key = ${literal(key)}`),

    // The decision itself. expense_key is unique here, so an expense can have one
    // decision and every later insert fails with DUPLICATE_VALUE.
    insertDecision: (d) => datastore.table(DECISIONS).insertRow({
      decision_id: d.id,
      expense_key: d.key,
      decision: d.decision,
      reason: d.reason,
      decider_id: d.byId,
      decider_name: d.byName,
      decider_email: d.byEmail,
      decided_at: d.at,
    }),

    async findDecisions(keys) {
      if (!keys.length) return [];
      const rows = await query(DECISIONS, `SELECT * FROM ${DECISIONS} WHERE expense_key IN (${keys.map(literal).join(',')})`);
      return rows.map((r) => ({
        id: r.decision_id,
        key: r.expense_key,
        decision: r.decision,
        reason: r.reason || '',
        byId: String(r.decider_id),
        byName: r.decider_name || '',
        at: r.decided_at,
      }));
    },
  };
}

// ZCQL has no bind parameters. Only UUIDs, user IDs and two fixed words are ever
// put into a query, so refuse everything else instead of trying to escape it.
function literal(value) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new Error('Unsafe value for a ZCQL query');
  return `'${value}'`;
}

// Data Store returns numbers as text, so convert them here.
function toExpense(r) {
  return {
    rowId: String(r.ROWID),
    key: r.expense_key,
    submitterId: String(r.submitter_id),
    submitterName: r.submitter_name || '',
    amountMinor: Number(r.amount_minor),
    currency: r.currency_code,
    category: r.category,
    spentOn: r.spent_on,
    description: r.details || '',
    hash: r.request_hash,
    submittedAt: r.submitted_at,
    queueState: r.queue_state,
  };
}

module.exports = { connect };
