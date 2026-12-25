import { zcAuth } from './auth.bundle.js';

const API = '/server/expenses_api';
const HOME = '/app/index.html';
const $ = (id) => document.getElementById(id);
let me;
let draftKey = crypto.randomUUID();

// Everything from the server is added as text, never as HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function notice(message, isBad = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('bad', isBad);
}

async function api(path, body) {
  const response = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    credentials: 'include',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({ message: 'The server is busy or sent an unexpected answer. Please try again.' }));
  if (!response.ok) throw Object.assign(new Error(data.message), { status: response.status, code: data.error });
  return data;
}

function money(minor, currency) {
  const format = new Intl.NumberFormat(undefined, { style: 'currency', currency });
  return format.format(minor / 10 ** format.resolvedOptions().maximumFractionDigits);
}

function row(expense, inQueue) {
  const item = el('li', {},
    el('p', { className: 'top' }, el('span', { textContent: money(expense.amountMinor, expense.currency) }), el('span', { textContent: expense.status })),
    el('p', { textContent: expense.description }),
    el('p', { className: 'small', textContent: `${expense.submitter}, ${expense.category}, spent on ${expense.spentOn}` }),
    ...expense.history.map((h) => el('p', {
      className: 'small',
      textContent: `${h.event} by ${h.by}, ${new Date(h.at).toLocaleString()}${h.reason ? `: ${h.reason}` : ''}`,
    })));
  if (inQueue && !expense.canDecide) item.append(el('p', { className: 'small', textContent: 'This is yours, so another manager has to decide it.' }));
  if (inQueue && expense.canDecide) {
    const reason = el('input', { maxLength: 500, autocomplete: 'off' });
    const decide = (decision) => act(item, () => api(`/expenses/${expense.key}/decision`, { decision, reason: reason.value }), `Expense ${decision}.`);
    item.append(el('div', { className: 'actions' },
      el('label', {}, 'Reason (needed to reject)', reason),
      el('button', { type: 'button', textContent: 'Approve', onclick: () => decide('approved') }),
      el('button', { type: 'button', textContent: 'Reject', className: 'plain', onclick: () => decide('rejected') })));
  }
  if (!inQueue && expense.status === 'pending') {
    item.append(el('div', { className: 'actions' }, el('button', {
      type: 'button', textContent: 'Withdraw', className: 'plain',
      onclick: () => act(item, () => api(`/expenses/${expense.key}/withdraw`, {}), 'Expense withdrawn.'),
    })));
  }
  return item;
}

async function act(container, action, done) {
  const buttons = container.querySelectorAll('button');
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await action();
    await refresh();
    notice(done);
  } catch (err) {
    if (err.status === 409) await refresh();
    notice(err.message, true);
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}

async function load(view, offset = 0) {
  const { items, nextOffset } = await api(`/expenses?view=${view}&offset=${offset}`);
  const list = $(`${view}-list`);
  if (!offset) list.replaceChildren();
  list.append(...items.map((e) => row(e, view === 'queue')));
  if (!list.children.length) list.append(el('li', { textContent: 'Nothing here.' }));
  $(`${view}-more`).hidden = nextOffset === null;
  $(`${view}-more`).onclick = () => load(view, nextOffset).catch((err) => notice(err.message, true));
}

const refresh = () => Promise.all([load('mine'), me.isManager && load('queue')]);

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const body = { ...Object.fromEntries(new FormData(form)), key: draftKey };
  await act(form, async () => {
    try {
      await api('/expenses', body);
    } catch (err) {
      // Keep the same key after a lost answer, so that trying again cannot submit twice.
      if (err.status === 409) draftKey = crypto.randomUUID();
      throw err;
    }
    draftKey = crypto.randomUUID();
    form.reset();
  }, 'Expense submitted.');
});

$('sign-in').onclick = () => zcAuth.hostedSignIn(HOME);
$('sign-out').onclick = () => zcAuth.signOut(HOME);

async function start() {
  // Loads the project details. Without this, the next call can go out before the
  // SDK knows the project ID, and sign-out has no address to go to.
  await zcAuth.init();
  const user = await zcAuth.isUserAuthenticated().catch((err) => {
    if (err.statusCode === 401) return false;
    throw err;
  });
  if (!user) {
    $('signed-out').hidden = false;
    return;
  }
  me = await api('/me');
  $('name').textContent = me.name;
  $('currency').textContent = me.currency;
  $('form').elements.category.append(...me.categories.map((c) => new Option(c, c)));
  $('who').hidden = false;
  $('signed-in').hidden = false;
  $('queue').hidden = !me.isManager;
  await refresh();
}

start().catch((err) => notice(`Could not load the page: ${err.message || err.statusCode || 'unknown error'}`, true));
