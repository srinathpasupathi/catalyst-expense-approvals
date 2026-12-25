# Expense approvals on Catalyst by Zoho

An expense approval app on Catalyst by Zoho: employees submit expenses, managers approve or reject them with a reason, and every step is kept.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

**The signed-in part has not been tested on a live Catalyst project.** Submitting, approving, rejecting and withdrawing were only tested on a local fake, and that is the main path of this app. Whether another website can misuse a signed-in session (CSRF) was not tested live either. Live tests covered only visitors without a login. Do the checks at the end of [step 4](#4-deploy) before anyone relies on it.

- Sign-in with Catalyst Authentication. The function asks Catalyst who is calling and never trusts an identity or role sent by the browser.
- Nobody can decide their own expense.
- An expense is decided once. If two managers click at the same moment, one decision is saved and the other person is told what it was.
- Submitting twice because of a slow connection creates one expense.

```
browser (client/)                       Catalyst web client hosting
   |  @zcatalyst/auth: sign in, sign out
   |  fetch /server/expenses_api/...
   v
expenses_api (functions/)               Advanced I/O function, Node 24
   |  user scope:  who is calling, which role
   |  admin scope: read and write rows
   v
Expenses, ExpenseDecisions              Data Store tables
```

## Status

- **Run live** on 25 December 2026 in the Development environment (India data centre), without a login: every route refused the caller, also with made-up credentials and a role in the request. Direct calls to the tables were refused. Nothing was saved. The page loaded at phone width and showed only the sign-in button. Details are in [RESULTS.md](RESULTS.md).
- **Tested locally only:** everything after sign-in, including the roles, the decision rules and two managers at the same moment. The fake lets several conditional UPDATEs win, and 20 decisions at once still give one. The 40 automated tests run the real function and the real `@zcatalyst` packages against a small fake of the Catalyst API (`dev/fake-catalyst.js`). The page was used at phone width with the same fake: submit, withdraw, approve, reject, sign out.
- **Not tested:** real sign-in and sign-out, real roles, this app's writes to Data Store, CSRF protection for a signed-in user, table access with a real `App User` login, the Production environment.

The function accepts only `Content-Type: application/json` for changes, so a plain form on another site cannot send one. What Catalyst itself does with requests from other sites was not tested.

## Quickest way

Give [PROMPT.md](PROMPT.md) to your coding agent.

## Try it without Catalyst

You need Node 22 or later.

```bash
npm run setup
npm test
npm run dev
```

`npm run dev` serves the app on `http://127.0.0.1:3000` with a fake sign-in and data in memory.

## Set it up yourself

### 1. Sign-in and roles

In the Catalyst console, open your project and go to Authentication.

1. Set up [hosted authentication](https://docs.catalyst.zoho.com/en/cloud-scale/help/authentication/native-catalyst-authentication/hosted-authentication-type/introduction/). Leave public signup off, or anyone can create an account.
2. Under User Management, open Roles and [add a role](https://docs.catalyst.zoho.com/en/cloud-scale/help/authentication/user-management/roles/implementation/) named exactly `Manager`. Keep `App User` as the default role.
3. Add your people. Give `Manager` to those who approve.

### 2. Tables

Create two tables in Data Store. Tick Is Unique on `expense_key` in both tables when you create the column: it [cannot be changed later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/).

`Expenses`

| Column | Type | Settings |
|---|---|---|
| `expense_key` | VarChar, 36 | **Is Unique**, mandatory |
| `submitter_id` | VarChar, 50 | |
| `submitter_name` | VarChar, 255 | |
| `submitter_email` | VarChar, 255 | |
| `amount_minor` | BigInt | cents, not dollars |
| `currency_code` | VarChar, 3 | |
| `category` | VarChar, 20 | |
| `spent_on` | VarChar, 10 | |
| `details` | Text | |
| `request_hash` | VarChar, 64 | |
| `submitted_at` | VarChar, 30 | UTC, ISO 8601 |
| `queue_state` | VarChar, 10 | `pending` or `decided`, only used for the queue |

`ExpenseDecisions`

| Column | Type | Settings |
|---|---|---|
| `expense_key` | VarChar, 36 | **Is Unique**, mandatory |
| `decision_id` | VarChar, 36 | |
| `decision` | VarChar, 20 | |
| `reason` | Text | |
| `decider_id` | VarChar, 50 | |
| `decider_name` | VarChar, 255 | |
| `decider_email` | VarChar, 255 | |
| `decided_at` | VarChar, 30 | UTC, ISO 8601 |

For both tables, open [Scopes & Permissions](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/) and clear every permission for `App User` and `Manager`. This matters: on 25 December 2026, new tables in the test project had Select switched on for `App User`. With Select left on, a signed-in user can read the table from the browser and skip the checks in this app.

### 3. Settings

In `functions/expenses_api/catalyst-config.json`:

| Variable | Meaning | Default |
|---|---|---|
| `MANAGER_ROLES` | Role names that may decide, separated by commas | `Manager` |
| `CURRENCY` | Three-letter currency code for new expenses | `USD` |

### 4. Deploy

The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

```bash
npm install -g zcatalyst-cli
catalyst login
npm run setup
catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
catalyst deploy
```

`init` may reformat `catalyst.json`. The content must stay the same. The deploy builds `client/auth.bundle.js` first and prints the address of the app, which ends in `/app/index.html`. A first deploy can show a 404 there for a few seconds.

A project has one web client, and it keeps its first name. If yours already has one, this deploy replaces that page. If the deploy then stops with "Cannot have different name than ...", put the name from the message in `client/client-package.json`.

Then check three things: a signed-out visitor sees only the sign-in button, an employee does not see the queue, and a manager cannot decide their own expense.

## API

All paths start with `/server/expenses_api`. Every route needs a signed-in user. To try them with curl, run `npm run dev` and use its fake session:

```bash
API=http://127.0.0.1:3000/server/expenses_api
KEY=$(node -p 'crypto.randomUUID()')

curl -b dev_user=emma -H 'Content-Type: application/json' $API/expenses \
  -d "{\"key\":\"$KEY\",\"amount\":\"12.50\",\"category\":\"meals\",\"spentOn\":\"2026-12-01\",\"description\":\"Team lunch\"}"

curl -b dev_user=mia "$API/expenses?view=queue"

curl -b dev_user=mia -H 'Content-Type: application/json' $API/expenses/$KEY/decision \
  -d '{"decision":"rejected","reason":"No receipt"}'

curl -b dev_user=emma $API/expenses/$KEY
```

| Route | Who | Result |
|---|---|---|
| `GET /me` | anyone signed in | name, whether they are a manager, form options |
| `GET /expenses?view=mine&offset=0` | anyone signed in | their own expenses, 25 a page |
| `GET /expenses?view=queue&offset=0` | managers | expenses waiting for a decision |
| `GET /expenses/KEY` | owner, managers | one expense with its history |
| `POST /expenses` | anyone signed in | 201, or 200 if this key was already saved |
| `POST /expenses/KEY/decision` | managers, not the owner | 200, or 409 if already decided |
| `POST /expenses/KEY/withdraw` | owner | 200, or 409 if already decided |

## How one decision stays one decision

"Read the status, then change it" would let two managers both succeed. Here the decision is one insert into `ExpenseDecisions`: who, what, why and when. Its `expense_key` is a unique column, so an expense can have only one decision. Whoever comes second gets `DUPLICATE_VALUE`, and the app shows them the decision that was saved.

Withdrawing is the same insert, so it cannot cross with an approval. The reason is free text, so it goes in with `insertRow` and never into a ZCQL query.

After the insert, the app sets `queue_state` on the expense to `decided`, which takes it out of the queue. This is only a note. If saving it fails, the decision still counts, and the next look at the queue repairs the note.

**Why not a conditional UPDATE?** `UPDATE ... SET status = 'approved' WHERE ... AND status = 'pending'` is not a lock: do not count on only one of several overlapping calls getting a row back. An insert into a unique column is. Measured on 25 December 2026 in the Development environment, with a small test function and not with this app: of 20 overlapping inserts with the same unique value, one was saved, in 3 runs out of 3.

Submitting is protected by a [unique column](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/). The page creates the key, so sending the same expense twice finds the first one.

## Things that can catch you out

- **Old SDK versions on Node 20.** `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, `npm install @zcatalyst/auth` without a version quietly installs 0.0.4. The versions here are pinned; keep them pinned.
- **A forgotten Is Unique.** The function checks `expense_key` in both tables before its first write and refuses to save anything if one is not unique. The reason is in the function log.
- **`queue_state` is not the decision.** Reports and exports must read `ExpenseDecisions`.
- **`LIMIT` counts from 1 in ZCQL.** `LIMIT 1,25` gives the first 25 rows. Paging with 0, 25, 50 shows one row twice per page.
- **`new Datastore(app)`, always with the app.** Always pass the app to the service class, so calls run with the scope you chose. A test checks it.
- **`zcAuth.init()` comes first in the browser.** Without it, `isUserAuthenticated()` can call `/project/undefined/` and get a 404, so the page never loads. A test checks the order.
- **Role names are compared exactly.** `manager` is not `Manager`. With `MANAGER_ROLES` empty, nobody can approve.
- **The audit trail is not tamper-proof.** The app never edits or deletes a decision, but anyone with console access to the project can.
- **Any manager can decide any expense.** There are no teams, amount limits or second approvals. One person with two accounts can also approve their own expense.
- **Changes to the variables happen in two places.** Edit `catalyst-config.json`, not only the console, because a deploy sends the values in that file.
- **There are no emails and no receipts.** Managers have to open the queue.

## When not to use this

If you need receipts, mileage, policies, reimbursement or accounting entries, use a finished expense product. Use this when you want a small approval flow you can change, or a pattern for one-time decisions on Data Store.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-helpdesk](https://github.com/srinathpasupathi/catalyst-helpdesk): tickets, replies and internal notes
- [catalyst-appointment-booking](https://github.com/srinathpasupathi/catalyst-appointment-booking): take bookings without double booking
- [catalyst-feedback-board](https://github.com/srinathpasupathi/catalyst-feedback-board): collect ideas and votes from visitors
- [catalyst-saas-starter](https://github.com/srinathpasupathi/catalyst-saas-starter): start a multi-tenant web app with workspaces and roles

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT. `npm run build` puts parts of the Apache-2.0 licensed `@zcatalyst` packages into `client/auth.bundle.js`.
