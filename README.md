# Redwood Grill Website

A standalone Node.js website project for Redwood Grill.

## Included
- Responsive public website with Redwood Grill branding, menu categories, item descriptions and prices.
- Public menu is informational only. All food items are marked unavailable; there is no cart, order, food checkout, or food payment route.
- Customer account registration and login with unique email and username, bcrypt password hashing, session cookies, rate limiting, and CSRF protection.
- Owner role assigned server-side only to `dominickh112004@gmail.com`.
- Private owner dashboard to view Live Stripe products/prices and verified fundraiser contributions.
- Fundraiser contribution flow using Stripe-hosted Checkout Sessions. Contribution amounts: $5–$5,000 USD.
- Stripe webhook signature verification, replay tolerance, event deduplication, and paid-only contribution counting.
- All menu prices created by the owner dashboard are created inactive.
- No public recipes, ingredient formulas, kitchen instructions, or kitchen manuals.

## Important payment status
Fundraiser checkout is implemented but **will not accept payments until the Live Stripe API key and webhook signing secret are configured on the server**. Food ordering and menu purchases remain disabled in code.

Fundraiser copy discloses that contributions support a for-profit startup, are not tax-deductible, do not buy equity, and provide no financial return. Confirm this wording and your refund/cancellation policy before publishing.

## Run locally
1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env`.
3. Set a long random `SESSION_SECRET`.
4. Run `npm install`.
5. Run `npm start`.
6. Open `http://localhost:3000`.

The local SQLite database and sessions are created in `data/`.

## Configure Live Stripe fundraiser payments
On the production server only, set:
- `STRIPE_SECRET_KEY`: a Live restricted API key with only the Checkout Session create permissions needed by this website. Never put it in frontend files or commit it.
- `STRIPE_WEBHOOK_SECRET`: the signing secret for the production webhook endpoint.
- `APP_URL`: the final HTTPS website URL.
- `SESSION_SECRET`: a strong random secret.
- `NODE_ENV=production`.

In the Live Stripe Dashboard, create a webhook endpoint:
`https://YOUR-DOMAIN/api/stripe/webhook`

Subscribe to:
- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`

Copy its signing secret to the server's secret manager/environment setting. Verify the endpoint using Stripe's webhook test tools before opening contributions publicly. Do not enable Stripe Tax until business address and registration settings are complete.

## Before public launch
- Choose and configure a hosting provider and domain.
- Configure HTTPS and persistent storage for SQLite (or migrate to managed PostgreSQL for multi-instance hosting).
- Configure the Live Stripe key and webhook secret in hosting secrets.
- Confirm the campaign target, use of funds, refund policy, contact email, privacy policy, and terms.
- Review applicable laws and tax treatment with a qualified professional. Do not describe contributions as charitable or tax-deductible.
- Test successful, cancelled, failed, duplicate, and delayed payment webhook cases.
- Verify owner registration for the exact owner email and verify a different email receives only customer access.
- Keep food ordering disabled until separately authorized.

## Security notes
- Stripe secrets are server-side only.
- The app uses Stripe-hosted Checkout; it does not collect card numbers.
- The webhook handler verifies the Stripe signature and only counts `payment_status=paid`.
- A restricted key is preferred over a full-access secret key.
- Use a persistent encrypted secret store on your hosting platform.
