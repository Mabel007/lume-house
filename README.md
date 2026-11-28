# Lumé House

**Beautiful things live here.**

Lumé House is a home and lifestyle e-commerce portfolio experience for Sierra Leone, designed and built by [Naj Builds](https://najbuilds.com). It demonstrates a complete storefront and administration workflow: hosted catalogue management, authenticated shopping, trusted order placement, durable order history and server-side order notifications.

**Live storefront:** https://lume.najbuilds.com  
**Market:** Sierra Leone · **Checkout currency:** NLE

> This repository may contain work in progress. A feature branch or preview deployment can include functionality that is not yet released to production.

## What the application does

### Customer storefront

- Browse a hosted catalogue of home and lifestyle products, search and filter, and view product details and variants.
- Shop with a guest cart or a persisted, account-linked cart.
- Sign in with Google, edit customer profile defaults and view personal order history.
- Choose Freetown delivery or pickup, review a trusted quote and place an order.
- Follow orders from placement through history and fulfilment information.
- See NLE prices with optional informational estimates in other currencies. NLE remains the only checkout currency.

### Administration

- Protected admin sign-in with role-gated workspaces.
- Catalogue, variant, inventory and reviewed product-media workflows.
- Order management, fulfilment interfaces, reporting, filtering and export workflows.

Inviting new administrative members and finer delegated-role boundaries are not part of the released experience.

### Current release status

The production baseline includes country eligibility, saved addresses, order history and notifications, premium storefront design, and account, orders, forms and empty-state improvements. Responsive and accessibility polish is part of the current baseline. Broader cross-browser, physical-device and final-release acceptance remains pending.

Order placement is separate from payment confirmation. A successfully placed order is recorded as awaiting payment; it is not a claim that payment has settled.

## Technology

| Layer | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS |
| Routing | React Router |
| Backend | Supabase PostgreSQL, Auth, Row Level Security, Edge Functions |
| Hosting | Vercel |
| Transactional email | Resend via server-side configuration |

Lumé House Web shares commerce data contracts with Lumé House Mobile, which is maintained in a separate repository.

## Architecture and trust boundaries

```text
Customer / Admin browser
  ├─ React storefront and protected admin UI
  ├─ Supabase Auth and owner/role-restricted reads
  └─ Authenticated Edge Functions
       ├─ Trusted cart/order and direct-order operations
       ├─ Product media operations
       └─ Order email processing
               ↓
       PostgreSQL transactions + RLS
```

Prices, inventory eligibility, order ownership, zone fees and totals are derived by trusted backend operations. Browser-supplied totals, labels and payment-success claims are not authoritative. Orders keep immutable historical snapshots of customer, fulfilment, zone and product/price details.

### Payments

Orange Money and Afrimoney are checkout selections and order metadata. There is no live collection, provider verification or reconciliation integration. Newly placed orders await payment confirmation. Never enter mobile-money PINs or OTPs in this application.

### Email

Resend is implemented server-side with durable order-confirmation jobs. Sending is attempted after an order is committed, and a delivery failure does not roll back or delete the order. The default testing sender has recipient restrictions; verified-domain configuration and deliverability are separate operational work. There is no scheduler or automatic retry: an unsent job requires an explicitly authorized action.

## Environments

- **Production:** https://lume.najbuilds.com
- **Staging:** a separate preview deployment and non-production Supabase project, with exact-origin CORS rules. Preview hostnames are not interchangeable with an approved stable staging alias.

Never point staging development or test-order workflows at production Supabase. Database migrations, privileged functions and deployment secrets are separate, reviewed operations. A frontend merge alone does not apply a database migration.

## Run locally

Requires **Node.js 22.12+** and access to a suitable non-production Supabase environment.

```powershell
npm.cmd ci
# Copy .env.example to .env.local and populate public development values.
npm.cmd run dev
```

The browser requires `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Never put service-role keys, provider API keys, OAuth client secrets, database passwords or other private credentials in `VITE_*` variables or committed files.

## Validation

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run typecheck:functions
npm.cmd test
npm.cmd run build
git diff --check
```

Some database and security tests use a disposable local SQL harness; see [Supabase backend documentation](supabase/README.md) and [local Supabase setup](supabase/local/README.md). Human browser acceptance, CI checks and production smoke tests remain separate release gates.

## Documentation

- [Supabase backend and local validation](supabase/README.md)
- [Local Supabase environment](supabase/local/README.md)
- [Direct-order contract](docs/direct-order-contract.md)
- [CORS origin contract](docs/cors-origin-contract.md)
- [Saved addresses specification](docs/s02-new-01-saved-addresses-specification.md)
- [Staging CORS guidance](docs/staging-cors.md)

## Current limitations

- Real mobile-money collection, verification and reconciliation are not integrated.
- Automatic location-based currency detection, browser push notifications, native mobile push and production-infrastructure expansion are out of scope.
- Customer payments remain awaiting confirmation after order placement.
- Staging email may be intentionally disabled. Provider acceptance, delivery and human receipt are distinct outcomes.
- Broader accessibility, performance and cross-browser acceptance are ongoing.
- Database changes must be reviewed as forward migrations; hosted data is never reset or replayed to resolve uncertainty.

## About

Lumé House is designed and built by **[Naj Builds](https://najbuilds.com)** as a portfolio e-commerce product for the Sierra Leone market.

For enquiries: **contact@najbuilds.com**.
