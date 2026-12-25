'use strict';
// The tables from the README, and three people to sign in as.
const TABLES = {
  Expenses: {
    expense_key: { unique: true, max: 36 }, submitter_id: { max: 50 }, submitter_name: { max: 255 }, submitter_email: { max: 255 },
    amount_minor: {}, currency_code: { max: 3 }, category: { max: 20 }, spent_on: { max: 10 }, details: { max: 10000 },
    request_hash: { max: 64 }, submitted_at: { max: 30 }, queue_state: { max: 10 },
  },
  ExpenseDecisions: {
    expense_key: { unique: true, max: 36 }, decision_id: { max: 36 }, decision: { max: 20 }, reason: { max: 10000 }, decider_id: { max: 50 },
    decider_name: { max: 255 }, decider_email: { max: 255 }, decided_at: { max: 30 },
  },
};

const person = (user_id, first_name, role_name) => ({
  user_id, first_name, last_name: 'Example', email_id: `${first_name.toLowerCase()}@example.com`, status: 'ACTIVE',
  role_details: { role_id: '1', role_name },
});
const USERS = {
  emma: person('101', 'Emma', 'App User'),
  mia: person('201', 'Mia', 'Manager'),
  max: person('202', 'Max', 'Manager'),
};

module.exports = { TABLES, USERS };
