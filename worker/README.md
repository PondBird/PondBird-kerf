# Kerf's account server

A small Cloudflare Worker with a D1 database. When it is set up, the Kerf website asks
everyone to create an account (an email and a password) before the app opens. Accounts are
free; Kerf Pro, $20 a month through Stripe, adds the design assistant (billed to your
Anthropic API key, up to $2 a day and $15 a month per member), every component and the designs gallery.
Until the server is set up, the website works as before: open to anyone, assistant on each
person's own key.

What it holds, per account: the email, the name if one was given, a salted hash of the
password, a hash of the recovery code, the account's designs, how much of the assistant
the account used each day, and for Kerf Pro the Stripe customer and subscription ids and
when the plan renews (never card details: those stay with Stripe). Designs published to
the gallery are stored with their picture, title, description and the name the author
chose to show, plus who gave them a thumbs up and any reports. Passwords never reach it: the browser stretches the password
(PBKDF2-SHA256, 600,000 rounds) and sends only the result.

Designs are saved to the account as people work, so they open on any device signed in to
it. Each browser keeps a copy too, so Kerf keeps working offline and sends the changes
when it is back online; when two devices change the same design, the later change wins.
An account can hold up to 1,000 designs and 50 MB.

A forgotten password is reset with an emailed link once emails are set up (see Emails
below). Until then Kerf sends no emails, and people reset it with the recovery code shown
when they created the account.

## Costs

- Cloudflare: the free plan covers it (100,000 requests and 5 million database reads a day).
- Anthropic: what the assistant uses, up to the caps in `wrangler.toml`. Only Kerf Pro
  members can use it (`USER_DAILY_USD = "0"` for free accounts), each up to
  `PRO_DAILY_USD`, $2 a day, and `PRO_MONTHLY_USD`, $15 a month. Pro runs on Claude Sonnet
  5.5 by default (the first of `PRO_MODELS`), at about 20 to 40 cents a reply: 5 to 10
  replies a day and 40 to 75 a month. Haiku 5.5 costs about a twentieth as much (well over
  1,000 replies a month) and Opus 5.5 about twice as much. The month runs from the day
  each member's subscription renews (the calendar month for Pro given by hand), so no
  member can cost more than $15 a month against the $20 they pay. On Sonnet, a member who
  uses the assistant most days will reach the $15. Keep a monthly spend limit on the
  Anthropic key too (Claude Console, Limits), as a backstop for everyone together.
- Stripe: its card fee (in the US 2.9% + 30¢ a payment, more for cards from abroad), its
  Billing fee for subscriptions (0.7%), and 0.5% more with Stripe Tax: roughly $1.05 of
  each $20. Check stripe.com/pricing for your country.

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

## Kerf Pro: take payments with Stripe

Until this is done the app shows Kerf Pro as "not on sale yet", and only accounts you give
Pro by hand (see Running it) can use the assistant and the gallery. Do it all in Stripe's
**test mode** first (the toggle at the top of the Stripe dashboard), try a purchase with the
card number 4242 4242 4242 4242, then repeat the steps in live mode.

1. **A Stripe account.** Sign up at [dashboard.stripe.com](https://dashboard.stripe.com/register)
   and fill in the business details Stripe asks for before it pays out.
2. **The product.** In **Product catalog**, **Add product**: name it "Kerf Pro", choose
   **Recurring**, **$20.00**, **Monthly**, and save. Open the price and copy its id, which
   starts `price_`.
3. **The secret key.** In **Developers**, **API keys**, reveal and copy the **Secret key**
   (`sk_live_…`, or `sk_test_…` in test mode).
4. **The webhook.** In **Developers**, **Webhooks**, **Add endpoint**: the URL is your
   server's address with `/stripe/webhook` on the end, for example
   `https://kerf-assistant.your-name.workers.dev/stripe/webhook`. Choose the events
   `checkout.session.completed`, `customer.subscription.created`,
   `customer.subscription.updated` and `customer.subscription.deleted`. Save it, then copy
   its **Signing secret** (`whsec_…`).
5. **The customer portal.** In **Settings**, **Billing**, **Customer portal**, allow
   customers to update payment methods, see invoices and cancel (at the end of the billing
   period), and save. Kerf's Manage subscription button opens this page.
6. **GitHub.** In this repository's **Settings**, **Secrets and variables**, **Actions**:
   - secrets `STRIPE_SECRET_KEY` (step 3) and `STRIPE_WEBHOOK_SECRET` (step 4)
   - variable `KERF_STRIPE_PRICE` (the `price_…` id from step 2)
   - optional variable `KERF_STRIPE_TAX` set to `on`, if you have turned on Stripe Tax
     and want it to add sales tax or VAT at checkout. Selling to the public usually means
     collecting tax somewhere; Stripe Tax does the sums, but registering where you owe it
     is up to you. A merchant of record such as Paddle or Lemon Squeezy takes all of that
     on for a larger fee, and would need a different integration.
7. **Deploy.** Run **Deploy account server**. Its summary says whether Kerf Pro is on sale.

Never paste these keys anywhere but GitHub's secrets page: the repository is public.

The assistant also needs the `ANTHROPIC_API_KEY` secret from the setup above; without it,
Pro members see "The assistant is not switched on yet" and everything else still works.

How it fits together: Get Pro sends the person to a Stripe Checkout page and back to
`/app/?pro=done`, where the app asks the server to confirm the payment with Stripe. The
webhook keeps the plan up to date after that (renewals, failed payments, cancellations),
and the server also checks with Stripe once an hour if a plan looks out of date, so a
missed webhook corrects itself. A plan counts as Pro while Stripe calls the subscription
`active`, `trialing` or `past_due` (Stripe retries a failed card for a while before it
cancels). Deleting an account cancels its subscription straight away.

## Emails (optional): reset a forgotten password with a link

Without this, people reset a forgotten password with the recovery code they saved when
they signed up. With it, Forgot your password? emails them a link instead, and new
accounts are not shown a recovery code. Kerf sends no other emails.

You need a domain of your own to send from (Resend does not allow sending from Gmail,
Outlook and the like), and a free [Resend](https://resend.com) account.

1. **Add your domain to Resend.** Sign up, open **Domains**, **Add Domain**, and enter
   your domain (or a subdomain such as `mail.your-domain.com`). Add the DNS records Resend
   shows at the company that runs your domain's DNS, then wait until Resend shows the domain
   as verified (usually minutes).
2. **Create a Resend API key.** Open **API Keys**, **Create API Key**, choose **Sending
   access** for that domain, and copy the key.
3. **Tell GitHub.** In **Settings**, **Secrets and variables**, **Actions**:
   - on the **Secrets** tab, add `RESEND_API_KEY` with the key from step 2;
   - on the **Variables** tab, add `KERF_EMAIL_FROM` with the sender, for example
     `Kerf <no-reply@your-domain.com>` (the address must be on the verified domain).
4. **Redeploy.** Run **Deploy account server** from the **Actions** tab. Its summary says
   "Password reset emails are on". The website needs no redeploy: it asks the server.

The link in the email opens the Kerf home page, works for an hour, and works once. Each
account can ask for 3 emails an hour, and each internet address for 10.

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

Give one account a different monthly allowance, in US dollars (`0` for none, which suits
your own account; `NULL` goes back to the plan's $15):

```bash
npx wrangler d1 execute kerf-assistant --remote --command "UPDATE users SET monthly_usd = 0 WHERE email = 'someone@example.com'"
```

Give an account Kerf Pro without paying (yourself, a tester), or take it back with `0`:

```bash
npx wrangler d1 execute kerf-assistant --remote --command "UPDATE users SET pro_grant = 1 WHERE email = 'someone@example.com'"
```

See who is paying, and when each plan renews:

```bash
npx wrangler d1 execute kerf-assistant --remote --command "SELECT email, plan_status, datetime(plan_until / 1000, 'unixepoch') AS until, plan_cancels FROM users WHERE plan_status != '' OR pro_grant = 1"
```

Gallery reports, newest first, and how to hide a listing (it disappears from the gallery and
its picture stops loading; its author still sees it, marked as taken down by Kerf), or show
it again with `0`:

```bash
npx wrangler d1 execute kerf-assistant --remote --command "SELECT r.gallery_id, g.title, g.author, r.reason, datetime(r.created / 1000, 'unixepoch') AS reported FROM gallery_reports r JOIN gallery g ON g.id = r.gallery_id ORDER BY r.created DESC LIMIT 50"
```

```bash
npx wrangler d1 execute kerf-assistant --remote --command "UPDATE gallery SET hidden = 1 WHERE id = 'g_…'"
```

To stop requiring accounts, delete the `KERF_SERVER_URL` variable and run **Deploy
website** again. To switch the assistant off but keep accounts, delete the
`ANTHROPIC_API_KEY` secret in Cloudflare (Workers & Pages, kerf-assistant, Settings). To
stop selling Kerf Pro, delete the `KERF_STRIPE_PRICE` variable and run **Deploy account
server**; cancel existing subscriptions in the Stripe dashboard.

## Developing

```bash
npm install
npx wrangler d1 migrations apply kerf-assistant --local
npx wrangler dev
```

Put `ANTHROPIC_API_KEY=...` in `worker/.dev.vars` (ignored by git), and run the website
with `VITE_KERF_SERVER=http://127.0.0.1:8787 npm run dev` from the repository root. The
tests are in `tests/worker.test.ts`, `tests/account.test.ts` and `tests/pro.test.ts`, run with the rest
(`npm test` at the root).
