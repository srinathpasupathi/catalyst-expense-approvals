# Prompt

Paste this into your coding agent, in an empty folder.

```text
Set up this expense approval app in my Catalyst by Zoho project:
https://github.com/srinathpasupathi/catalyst-expense-approvals

1. Clone the repo. Read AGENTS.md and README.md before you change anything.
2. Check that Node is version 22 or later, then run "npm run setup" and "npm test". Stop if a test fails.
3. Check that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run. Do not ask me for passwords.
4. Show me my Catalyst projects and ask which one to use. Do not pick one yourself.
5. Walk me through README steps 1 and 2 in the console: hosted authentication, the Manager role, both tables with every column, Is Unique on expense_key in both tables, and no table permissions for App User and Manager. Create these for me only if you have a tool for it, and show me the list first.
6. Ask for my currency and for the role names that may approve. Put them in functions/expenses_api/catalyst-config.json.
7. Run "catalyst init" for the project I chose. Keep the catalyst.json from the repo.
8. Show me what you are about to deploy and wait for my yes. Then run "catalyst deploy".
9. Give me the app address and the checks from the end of README step 4, so I can do them with two accounts. Tell me that the signed-in flow was not tested live by the author.

Keep the unique columns, the insert that decides, the server-side role checks and the pinned @zcatalyst versions as they are.

Changes I want: (none)
```
