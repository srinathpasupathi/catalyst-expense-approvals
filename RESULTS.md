# Test results

What happened when this app ran on a live Catalyst project, called only by visitors without a login.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**Not covered:** no account was created and nobody signed in. Submitting, approving, rejecting and withdrawing were tested on the local fake only.

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development, shared with other tests |
| Data centre | India (`.in`) |
| Function | Advanced I/O, stack `node24`, 256 MB |
| Tables | Created as in the README, no permissions for `App User` |

## Every route without a login

```text
$ curl https://YOUR_APP_DOMAIN/server/expenses_api/me
{"error":"signed_out","message":"Sign in first"}
```

| Request | Result |
|---|---|
| `GET /me` | 401 |
| `GET /expenses?view=mine` and `view=queue` | 401 |
| `GET /expenses/KEY` | 401 |
| `POST /expenses`, also with role fields in the request | 401 |
| `POST /expenses/KEY/decision` | 401 |
| `POST /expenses/KEY/withdraw` | 401 |
| Unknown paths, `PUT`, `DELETE` | 401 |
| A made-up cookie, access token, user token or admin token | 401 |
| A made-up `x-zc-user-type: admin` header | 401 |
| A made-up ticket header | 500 `server_error`, without any data |

One request got a 429 from Catalyst and did not reach the function.

## Tables called directly without a login

| Request to `Expenses` and `ExpenseDecisions` | Result |
|---|---|
| Read, insert or delete rows | 401 |
| `SELECT` and `UPDATE` through ZCQL | 401 |

What a signed-in `App User` can reach was not tested.

## The page

The first version did not load on the live address:

```text
GET /baas/v1/project/undefined/project-user/current  404
```

The page asked who is signed in before the browser SDK knew the project ID. It now calls `zcAuth.init()` first. After that change the call was answered with 401, and the page showed the sign-in button. The local fake did not notice this before. It now answers 404 in the same case.

At 375 pixels wide the page did not scroll sideways.

## One decision per expense

The app decides with an insert into a unique column, because a conditional UPDATE is not a lock. The README has more on this.

The new version was raced on the local fake only: 20 decisions at the same moment, 3 rounds, one winner each time, and the other 19 were shown the winner's decision. This app's code was not raced on the live service, because that needs signed-in managers.

## Local tests

```text
$ npm test
tests 40
pass 40
fail 0
```

| Broken on purpose | Tests that failed |
|---|---|
| Everyone who decides is told that they won | 4 |
| `ExpenseDecisions.expense_key` is not unique and not checked | 3 |
| No check for one's own expense | 1 |

The page was used at 375 pixels wide with the fake sign-in: submit, withdraw, approve, reject without and with a reason, sign out. No sideways scrolling.

## Not tested live

- Sign-in, sign-out, roles, and everything that needs them
- This app's own reads and writes in Data Store
- Two managers at the same moment
- CSRF: whether another website can use the session of a signed-in user
- The Production environment, paid plans and other data centres
