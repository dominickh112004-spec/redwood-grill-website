# Redwood Grill Website

Redwood Grill is deployed through **GitHub + Netlify only**. The public site is served from `public/`; the API runs as a Netlify Function; persistent application data is stored in Netlify Database (PostgreSQL).

## Current safeguards

- Menu is informational only. Items are marked unavailable; food ordering, carts, menu purchases, and food checkout are disabled.
- Fundraiser checkout is a separate Stripe-hosted flow and accepts only Stripe Live credentials.
- Contributions are counted only after a verified Stripe webhook confirms the Checkout Session is paid. Webhook event IDs and Checkout Session IDs are deduplicated.
- Owner access is assigned server-side only to `dominickh112004@gmail.com`.
- Customer registration uses separate email and username fields, bcrypt password hashing, secure HTTP-only sessions, CSRF protection, and server-side rate limits.
- Owner dashboard reads the Stripe catalog and verified fundraiser contributions. Price creation is inactive-only.
- No recipes, ingredient formulas, preparation instructions, or kitchen manuals are published.

## Netlify deployment

The repository is configured with `netlify.toml`:

- Publish directory: `public`
- Functions directory: `netlify/functions`
- API function route: `/api/*`
- Owner dashboard route: `/admin`

Netlify Database is provisioned and migrated by Netlify when `@netlify/database` is installed and the project deploys. The schema migration is in `netlify/database/migrations/`. Do not manually run SQL against the hosted database or rewrite an already-applied migration; add a new migration for later schema changes.

For local development, install Node.js 20.12.2 or newer and Netlify CLI 26 or newer, then run:

```sh
npm install
netlify dev
```

## Netlify environment variables

Configure these in Netlify's site environment-variable settings. Never commit secret values or paste them into chat.

- `OWNER_EMAIL`: `dominickh112004@gmail.com`
- `APP_URL`: the final HTTPS Netlify site URL or custom domain
- `STRIPE_SECRET_KEY`: a Stripe **Live** secret or restricted key beginning with `sk_live_` or `rk_live_`
- `STRIPE_WEBHOOK_SECRET`: the signing secret for the production webhook endpoint

The API rejects Stripe test-mode keys. The fundraiser stays unavailable until both Live secrets are configured.

Create the Stripe Live webhook endpoint at:

`https://YOUR-SITE-DOMAIN/api/stripe/webhook`

Subscribe to:
- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`

Use the webhook signing secret from that Live endpoint. Do not enable Stripe Tax until the business address and registration details are ready.

## Before enabling fundraiser payments

Confirm the final campaign description, use of funds, refund/cancellation policy, contact details, privacy policy, and terms. Contributions support a for-profit startup, are not charitable or tax-deductible, do not purchase equity, and provide no financial return.

## Launch restrictions

Do not enable food ordering, menu purchases, cart functionality, or food checkout until the owner explicitly authorizes the launch. Menu prices remain inactive. DoorDash setup is a later launch task.
