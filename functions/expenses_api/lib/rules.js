'use strict';
// Every business rule lives here. No Catalyst calls, no I/O.
const crypto = require('crypto');
const { AppError } = require('./errors');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CATEGORIES = ['travel', 'meals', 'lodging', 'supplies', 'other'];
const PENDING = 'pending';
const DECIDED = 'decided';
const DAY_MS = 24 * 60 * 60 * 1000;

// pending is the only state with a way out. The three others are final.
const TRANSITIONS = {
  pending: ['approved', 'rejected', 'withdrawn'],
  approved: [],
  rejected: [],
  withdrawn: [],
};

function readConfig(env) {
  const managerRoles = String(env.MANAGER_ROLES || '').split(',').map((r) => r.trim()).filter(Boolean);
  const currency = String(env.CURRENCY || 'USD').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('CURRENCY must be a three-letter code');
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  return { managerRoles, currency, digits, categories: CATEGORIES };
}

const bad = (message) => new AppError(400, 'invalid_input', message);

function text(value, name, min, max) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw bad(`${name} must be text`);
  const clean = value.trim();
  if (clean.length < min) throw bad(`${name} is required`);
  if (clean.length > max) throw bad(`${name} can have at most ${max} characters`);
  return clean;
}

function parseKey(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw bad('key must be a lower-case UUID');
  return value;
}

// Works on the digits as text, so 0.1 + 0.2 problems never reach the database.
function parseAmount(value, digits) {
  const match = typeof value === 'string' && /^(\d{1,9})(?:\.(\d+))?$/.exec(value.trim());
  const fraction = (match && match[2]) || '';
  if (!match || fraction.length > digits) {
    throw bad(`amount must be text such as "${digits ? `12.${'5'.padEnd(digits, '0')}` : '12'}"`);
  }
  const minor = Number(match[1] + fraction.padEnd(digits, '0'));
  if (minor <= 0) throw bad('amount must be more than zero');
  return minor;
}

function parseDay(value, now) {
  const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const ms = match ? Date.UTC(+match[1], +match[2] - 1, +match[3]) : NaN;
  // Date.UTC turns 31 February into 3 March, so compare the round trip.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) throw bad('spentOn must be a real date, YYYY-MM-DD');
  // One day of slack: it can already be tomorrow where the employee is.
  if (ms > now.getTime() + DAY_MS) throw bad('spentOn cannot be in the future');
  return value;
}

function parseSubmission(body, config, now) {
  if (!config.categories.includes(body.category)) throw bad(`category must be one of: ${config.categories.join(', ')}`);
  const expense = {
    amountMinor: parseAmount(body.amount, config.digits),
    currency: config.currency,
    category: body.category,
    spentOn: parseDay(body.spentOn, now),
    description: text(body.description, 'description', 1, 500),
  };
  const hash = crypto.createHash('sha256').update(JSON.stringify(Object.values(expense))).digest('hex');
  return { key: parseKey(body.key), ...expense, hash };
}

const isManager = (user, config) => config.managerRoles.includes(user.role);
const isOwner = (user, expense) => user.id === expense.submitterId;

// People who may not see an expense get 404, so they cannot learn that it exists.
function assertCanSee(user, expense, config) {
  if (!expense || !(isOwner(user, expense) || isManager(user, config))) {
    throw new AppError(404, 'not_found', 'No such expense');
  }
}

function parseDecision(body) {
  if (body.decision !== 'approved' && body.decision !== 'rejected') throw bad('decision must be "approved" or "rejected"');
  return {
    decision: body.decision,
    reason: text(body.reason, body.decision === 'rejected' ? 'A reason for the rejection' : 'reason', body.decision === 'rejected' ? 1 : 0, 500),
  };
}

// Who may do what. This does not depend on the current state.
function assertMayApply(user, expense, decision, config) {
  if (decision === 'withdrawn') {
    if (!isOwner(user, expense)) throw new AppError(403, 'not_owner', 'Only the person who submitted an expense can withdraw it');
    return;
  }
  if (!isManager(user, config)) throw new AppError(403, 'not_manager', 'Only managers can decide expenses');
  if (isOwner(user, expense)) throw new AppError(403, 'own_expense', 'You cannot decide your own expense');
}

function canMove(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

module.exports = {
  CATEGORIES, PENDING, DECIDED, TRANSITIONS, readConfig, text, parseKey, parseAmount, parseDay, parseSubmission,
  parseDecision, assertCanSee, assertMayApply, isManager, canMove,
};
