# Kerf's account server

A small Cloudflare Worker with a D1 database. When it is set up, the Kerf website asks
everyone to create an account (an email and a password) before the app opens, and each
account gets a free daily allowance of the design assistant, billed to your Anthropic API
key. Until it is set up, the website works as before: open to anyone, assistant on each
person's own key.

What it holds, per account: the email, the name if one was given, a salted hash of the
password, a hash of the recovery code, and how much of the assistant the account used each
day. Passwords never reach it: the browser stretches the password (PBKDF2-SHA256, 600,000
rounds) and sends only the result. Kerf sends no emails, so a forgotten password is reset
with the recovery code shown when the account was created.

## Costs

- Cloudflare: the free plan covers it (100,000 requests and 5 million database reads a day).
- Anthropic: what the assistant uses, up to the caps in `wrangler.toml`. With the defaults
  each account can use $0.25 a day (about 15 to 25 replies on Claude Haiku 5.5) and
  everyone together at most $3 a day, so at most about $90 a month.

## Set it up (about 15 minutes, once)

1. **An Anthropic API key with a spending limit.** In the [Claude Console](https://platform.claude.com/settings/keys),
   create a key named "Kerf server" and copy it. Add credit under Billing, and set a monthly
   spend limit under Limits (for example $50) as a backstop to the caps below.
2. **A Cloudflare account.** Sign up free at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up).
   Open **Workers & Pages** once and pick your workers.dev subdomain when asked.
3. **A Cloudflare API token.** In Cloudflare, open **My Profile**, **API Tokens**,
   **Create Token**, and use the **Edit Cloudflare Workers** template. Under Permissions add
   one more row: **Account**, **D1**, **Edit**. Create it and copy the token. Then copy your
   **Account ID**, shown on the Workers & Pages overview page.
4. **GitHub secrets.** In this repository on GitHub, open **Settings**, **Secrets and
   variables**, **Actions**, and add three repository secrets:
   - `CLOUDFLARE_API_TOKEN`: the token from step 3
   - `CLOUDFLARE_ACCOUNT_ID`: the account ID from step 3
   - `ANTHROPIC_API_KEY`: the key from step 1
5. **Deploy the server.** Open the **Actions** tab, pick **Deploy account server**, and
   click **Run workflow**. When it finishes, its summary shows the server's address, like
   `https://kerf-assistant.your-name.workers.dev`.
6. **Point the website at it.** Back in **Settings**, **Secrets and variables**,
   **Actions**, open the **Variables** tab and add a repository variable `KERF_SERVER_URL`
   with that address. Then run the **Deploy website** workflow. From then on, the app asks
   for an account.

Changes to `worker/` redeploy the server by themselves after that.

## Running it

Change the limits in `wrangler.toml` (`[vars]`) and push.

Run these from `worker/`, with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set in
your shell, to look at or adjust accounts:

```bash
npx wrangler d1 execute kerf-assistant --remote --command "SELECT day, COUNT(*) AS accounts, ROUND(SUM(usd), 2) AS usd FROM usage GROUP BY day ORDER BY day DESC LIMIT 14"
```

```bash
npx wrangler d1 execute kerf-assistant --remote --command "UPDATE users SET daily_usd = 1 WHERE email = 'someone@example.com'"
```

```bash
npx wrangler d1 execute kerf-assistant --remote --command "UPDATE users SET blocked = 1 WHERE email = 'someone@example.com'"
```

To stop requiring accounts, delete the `KERF_SERVER_URL` variable and run **Deploy
website** again. To stop the free assistant but keep accounts, delete the
`ANTHROPIC_API_KEY` secret in Cloudflare (Workers & Pages, kerf-assistant, Settings).

## Developing

```bash
npm install
npx wrangler d1 migrations apply kerf-assistant --local
npx wrangler dev
```

Put `ANTHROPIC_API_KEY=...` in `worker/.dev.vars` (ignored by git), and run the website
with `VITE_KERF_SERVER=http://127.0.0.1:8787 npm run dev` from the repository root. The
tests are in `tests/worker.test.ts` and `tests/account.test.ts`, run with the rest
(`npm test` at the root).
