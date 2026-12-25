'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../functions/expenses_api/lib/rules');

const config = rules.readConfig({ MANAGER_ROLES: 'Manager, Finance', CURRENCY: 'USD' });
const now = new Date('2026-12-25T10:00:00Z');
const good = { key: '0b9f7c1e-6a52-4a7e-9d61-3a1f0c9b2d11', amount: '12.50', category: 'meals', spentOn: '2026-12-24', description: ' Lunch ' };

test('config: roles are split, and no roles means no managers', () => {
  assert.deepEqual(config.managerRoles, ['Manager', 'Finance']);
  assert.equal(rules.isManager({ role: '' }, rules.readConfig({})), false);
  assert.throws(() => rules.readConfig({ CURRENCY: 'DOLLARS' }));
});

test('amounts are converted without floating point', () => {
  assert.equal(rules.parseAmount('0.29', 2), 29);
  assert.equal(rules.parseAmount('1.1', 2), 110);
  assert.equal(rules.parseAmount('4.35', 2), 435);
  assert.equal(rules.parseAmount('999999999.99', 2), 99999999999);
  assert.equal(rules.parseAmount('500', rules.readConfig({ CURRENCY: 'JPY' }).digits), 500);
  assert.equal(rules.parseAmount('1.234', rules.readConfig({ CURRENCY: 'KWD' }).digits), 1234);
});

test('bad amounts are refused', () => {
  for (const value of ['0', '0.00', '-5', '1.999', '1e3', '1,50', '', ' ', '.5', '5.', 'NaN', '1234567890', 12.5, null, undefined]) {
    assert.throws(() => rules.parseAmount(value, 2), { code: 'invalid_input' }, String(value));
  }
  assert.throws(() => rules.parseAmount('5.5', 0), { code: 'invalid_input' });
});

test('dates must exist and not be in the future', () => {
  assert.equal(rules.parseDay('2028-02-29', new Date('2028-03-01T00:00:00Z')), '2028-02-29');
  assert.equal(rules.parseDay('2026-12-26', now), '2026-12-26');
  for (const value of ['2026-02-29', '2026-02-31', '2026-13-01', '2026-12-27', '25/12/2026', '', 20261224, null]) {
    assert.throws(() => rules.parseDay(value, now), { code: 'invalid_input' }, String(value));
  }
});

test('a submission is cleaned, and its hash follows its content', () => {
  const a = rules.parseSubmission(good, config, now);
  assert.equal(a.description, 'Lunch');
  assert.equal(a.amountMinor, 1250);
  assert.equal(a.hash, rules.parseSubmission({ ...good, amount: '12.5' }, config, now).hash);
  assert.notEqual(a.hash, rules.parseSubmission({ ...good, amount: '12.51' }, config, now).hash);
});

test('bad submissions are refused', () => {
  const wrong = [
    { key: "x' OR '1'='1" }, { key: good.key.toUpperCase() }, { key: undefined }, { category: 'yachts' }, { category: undefined },
    { description: '' }, { description: '   ' }, { description: 'x'.repeat(501) }, { description: {} },
  ];
  for (const change of wrong) assert.throws(() => rules.parseSubmission({ ...good, ...change }, config, now), { code: 'invalid_input' }, JSON.stringify(change));
});

test('only pending has a way out', () => {
  const states = ['pending', 'approved', 'rejected', 'withdrawn'];
  const allowed = states.flatMap((from) => states.filter((to) => rules.canMove(from, to)).map((to) => `${from}>${to}`));
  assert.deepEqual(allowed, ['pending>approved', 'pending>rejected', 'pending>withdrawn']);
  assert.equal(rules.canMove('unknown', 'approved'), false);
});

test('a rejection needs a reason, an approval does not', () => {
  assert.throws(() => rules.parseDecision({ decision: 'rejected', reason: '  ' }), { code: 'invalid_input' });
  assert.deepEqual(rules.parseDecision({ decision: 'approved' }), { decision: 'approved', reason: '' });
  for (const decision of ['withdrawn', 'pending', undefined]) assert.throws(() => rules.parseDecision({ decision }), { code: 'invalid_input' });
});
