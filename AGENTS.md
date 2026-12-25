# For coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Expense approvals on Catalyst by Zoho. One web client, one Advanced I/O function, two Data Store tables.

## Layout

- `functions/expenses_api/lib/rules.js`: all business rules, no I/O
- `functions/expenses_api/lib/expenses.js`: use cases
- `functions/expenses_api/lib/store.js`: the only file with Catalyst SDK calls
- `functions/expenses_api/lib/app.js`: routes, body parsing, error answers
- `client/`: the page. `client/auth.bundle.js` is built from `web/auth.js`, do not edit it
- `dev/`: fake Catalyst API and local server, never deployed

## Commands

- `npm run setup`: install the root and the function
- `npm test`: 40 tests
- `npm run dev`: local app with a fake sign-in on `http://127.0.0.1:3000`
- `catalyst deploy`: ask the user first

## Catalyst facts this code relies on

- Use `@zcatalyst/auth` 1.0.1 and `@zcatalyst/datastore` 1.0.0, exact versions, Node 22 or later, stack `node24`. On Node 20 an unpinned install silently gives 0.0.x.
- Do not add `zcatalyst-sdk-node` or Web SDK v4. They have been [deprecated since 1 October 2026](https://docs.catalyst.zoho.com/en/announcements/2026/js-sdk-launch/).
- `zcAuth.init(req, { scope: 'user' })` throws `app/AUTH_ERROR` or `app/INVALID_CREDENTIAL` for a signed-out visitor.
- Pass `scope` to every `zcAuth.init`, and `app` to every component: `new Datastore(app)`. Always pass the app to the service class, so calls run with the scope you chose.
- In the browser, `await zcAuth.init()` before any other `zcAuth` call. It loads the project ID that `isUserAuthenticated()` and `signOut()` need.
- `executeZCQLQuery` is a method of `Datastore` and returns rows wrapped as `{ TableName: { ... } }`. Numbers can come back as text.
- Failed calls reject with a plain object `{ statusCode, code, message }`, not an `Error`.
- Only visitors without a login were tested live. The signed-in flow was tested on the local fake. Do not tell the user it is proven.
- The SDK repeats a request after a connection error, so an insert can report a duplicate of itself. Read the row back and see whose `decision_id` it has.
- A conditional UPDATE is not a lock. Use an insert into a unique column.
- `LIMIT offset,count` counts from 1.
- An Advanced I/O function is at `/server/expenses_api/...`, without `/execute`.
- ZCQL has no bind parameters here. Only values that pass `literal()` in `store.js` may go into a query.

## Do not change

- `Expenses.expense_key` and `ExpenseDecisions.expense_key` must stay unique.
- The decision is the insert in `insertDecision`. Do not turn it into an UPDATE, and never decide anything from `queue_state`.
- Never update or delete rows in `ExpenseDecisions`.
- Identity and role come only from `getCurrentUser()`.
- The self-approval check stays on the server.
- App users get no permissions on the tables. `getStore()` runs only after `getUser()`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
