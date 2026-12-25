'use strict';
// The use cases. `store` is what lib/store.js returns.
const { randomUUID } = require('crypto');
const rules = require('./rules');
const { AppError } = require('./errors');

const PAGE_SIZE = 25;
const { PENDING } = rules;

function createExpenses({ store, config, now = () => new Date(), log = console }) {
  // An expense is decided when it has a row in ExpenseDecisions, and only then.
  // queue_state on the expense is a note that keeps the queue short. It is written
  // after the decision, so it can be late but never early.
  async function withDecisions(expenses) {
    const decisions = new Map((await store.findDecisions(expenses.map((e) => e.key))).map((d) => [d.key, d]));
    return expenses.map((expense) => ({ expense, decision: decisions.get(expense.key) }));
  }

  function statusOf({ expense, decision }) {
    if (decision) return decision.decision;
    // Marked but without a decision: someone deleted the row by hand. Do not reopen the expense.
    return expense.queueState === PENDING ? PENDING : 'unknown';
  }

  function present({ expense, decision }) {
    return {
      key: expense.key,
      submitter: expense.submitterName,
      amountMinor: expense.amountMinor,
      currency: expense.currency,
      category: expense.category,
      spentOn: expense.spentOn,
      description: expense.description,
      submittedAt: expense.submittedAt,
      status: statusOf({ expense, decision }),
      history: [
        { event: 'submitted', by: expense.submitterName, at: expense.submittedAt, reason: '' },
        ...(decision ? [{ event: decision.decision, by: decision.byName, at: decision.at, reason: decision.reason }] : []),
      ],
    };
  }

  async function load(user, key) {
    const expense = await store.findExpense(key);
    rules.assertCanSee(user, expense, config);
    return (await withDecisions([expense]))[0];
  }

  async function submit(user, body) {
    const input = rules.parseSubmission(body, config, now());
    await store.assertUniqueColumns();
    const row = {
      ...input,
      submitterId: user.id,
      submitterName: user.name,
      submitterEmail: user.email,
      submittedAt: now().toISOString(),
      queueState: PENDING,
    };
    let created = true;
    try {
      await store.insertExpense(row);
    } catch (err) {
      // Either this key was used before, or the insert worked and its answer got
      // lost on the way back. Reading the row by key tells the two apart.
      const existing = await store.findExpense(input.key);
      if (!existing) throw err;
      if (existing.submitterId !== user.id || existing.hash !== input.hash) {
        throw new AppError(409, 'key_reused', 'This key was already used for a different expense');
      }
      created = false;
    }
    return { created, expense: await get(user, input.key) };
  }

  async function get(user, rawKey) {
    return present(await load(user, rules.parseKey(rawKey)));
  }

  async function list(user, { view = 'mine', offset = '0' } = {}) {
    if (view !== 'mine' && view !== 'queue') throw new AppError(400, 'invalid_input', 'view must be "mine" or "queue"');
    if (!/^\d{1,6}$/.test(offset)) throw new AppError(400, 'invalid_input', 'offset must be a whole number');
    if (view === 'queue' && !rules.isManager(user, config)) throw new AppError(403, 'not_manager', 'Only managers can see the queue');
    const start = Number(offset);
    const filter = view === 'mine' ? { submitterId: user.id } : { pendingOnly: true };
    const rows = await store.listExpenses({ ...filter, offset: start, limit: PAGE_SIZE + 1 });
    const page = await withDecisions(rows.slice(0, PAGE_SIZE));
    // Decided, but the note was not saved. Save it now and leave it out.
    const late = view === 'queue' ? page.filter((entry) => entry.decision) : [];
    const removed = (await Promise.all(late.map((entry) => leaveQueue(entry.expense.key)))).filter(Boolean).length;
    return {
      items: page.filter((entry) => !late.includes(entry)).map((entry) => ({ ...present(entry), canDecide: view === 'queue' && entry.expense.submitterId !== user.id })),
      nextOffset: rows.length > PAGE_SIZE ? start + PAGE_SIZE - removed : null,
    };
  }

  async function apply(user, rawKey, { decision, reason }) {
    const key = rules.parseKey(rawKey);
    const before = await load(user, key);
    rules.assertMayApply(user, before.expense, decision, config);
    if (!rules.canMove(statusOf(before), decision)) return settled(user, before, decision, reason);

    await store.assertUniqueColumns();

    // This insert is the decision. ExpenseDecisions.expense_key is unique, so of
    // the people who try at the same moment, one insert works.
    const id = randomUUID();
    let failure;
    try {
      await store.insertDecision({
        id, key, decision, reason, byId: user.id, byName: user.name, byEmail: user.email, at: now().toISOString(),
      });
    } catch (err) {
      failure = err;
    }
    // Read back what counts. The SDK sends an insert again after a connection
    // error, so the "duplicate" can be our own row: the ID tells.
    const after = await load(user, key);
    if (!after.decision) throw failure || new Error('the decision is not there after an insert');
    await leaveQueue(key);
    if (after.decision.id === id) return present(after);
    return settled(user, after, decision, reason);
  }

  // Not fatal: the decision counts already, and the next look at the queue repairs this.
  async function leaveQueue(key) {
    try {
      await store.markDecided(key);
      return true;
    } catch (err) {
      log.error(`could not update the queue: ${err.statusCode || ''} ${err.code || err.message}`);
      return false;
    }
  }

  // Someone already decided. A repeat of the same request is fine, anything else is a conflict.
  function settled(user, entry, decision, reason) {
    const existing = entry.decision;
    if (existing && existing.byId === user.id && existing.decision === decision && existing.reason === reason) return present(entry);
    throw new AppError(409, 'already_decided', `This expense is already ${statusOf(entry)}`, { expense: present(entry) });
  }

  return {
    submit,
    get,
    list,
    decide: (user, key, body) => apply(user, key, rules.parseDecision(body)),
    withdraw: (user, key, body) => apply(user, key, { decision: 'withdrawn', reason: rules.text(body.reason, 'reason', 0, 500) }),
  };
}

module.exports = { createExpenses, PAGE_SIZE };
