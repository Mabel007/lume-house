# Lumé House Supabase backend

This document describes the Supabase architecture, ownership model and configuration boundaries used by the application. It is setup and architecture guidance, not hosted-state evidence.

## Schema and ownership

```text
auth.users → profiles
auth.users → carts → cart_items → products
auth.users → orders → order_items (product reference + historical snapshots)
                    → order_confirmation_jobs
```

| Table | Purpose and security |
| --- | --- |
| `profiles` | Auth UUID primary key, mutable customer defaults and own read/insert/update access. Auth supplies the account email. |
| `products` | Stable IDs, current integer NLE pricing, image/category/active metadata. Active products are publicly readable; browser writes are not permitted. |
| `carts` | The authenticated owner's current intent. |
| `cart_items` | Unique cart/product pairs, quantity 1–99 and current prices, with owner-scoped access. |
| `orders` | Durable LH reference, owner, immutable checkout/fulfilment/money snapshots and owner-only reads. |
| `order_items` | Historical names, quantities and unit prices read through an owned order; no browser writes. |
| `order_confirmation_jobs` | Server-only durable status, attempts, leases, sender/provider metadata and safe errors. |

All commerce tables use Row Level Security. Profiles are mutable defaults, carts are current intent and orders are historical snapshots. Checkout email is snapshotted independently; later product or profile changes never rewrite an order. Product deletion may null a historical reference without deleting its snapshot, and cart deletion does not delete orders.

Browser privileges forbid direct order/item writes, job access and ownership reassignment. Snapshot-protection triggers also guard trusted updates.

## Trusted checkout transaction

`place-order` verifies the caller's JWT with Auth `getUser` and calls `public.place_order` using that validated identity. The `SECURITY DEFINER` RPC uses a fixed empty search path and derives `auth.uid()` independently; it is executable by `authenticated`, never `anon`.

The transaction locks the owned cart and current active NLE products, validates bounded integer quantities and totals, and derives names and prices from trusted data. Submitted unit prices only detect stale quotes. Browser-supplied ownership, totals, zone labels, fee labels and payment status are not authoritative.

Configured delivery zones use integer NLE minor units: `zone-1` 4000, `zone-2` 5000 and `zone-3` 6000. Pickup is free at Lumley, Freetown. Delivery requires supported Freetown details; each order snapshots its zone, fee and address or pickup location. These are application configuration values, not researched courier rates.

An owner advisory lock and a unique `(user_id, checkout_request_id)` index provide durable idempotency. Order, items, confirmation job, total consistency and cart clearing commit in one transaction; a failed conversion leaves no partial data. New orders start with `status=placed` and `payment_status=awaiting_payment`.

Orange Money and Afrimoney are metadata only. There is no real processing or provider verification. The payer number is transient and only a masked last four digits persists; no PIN or OTP is collected.

## Order confirmation email

Resend is the configured provider; no other email provider is integrated. Sending is attempted after committed placement or an explicitly authorized service-only retry. Recipient and content come from persisted order snapshots, and email failure never deletes or rolls back an order.

Service-only claim/finish operations use claim tokens, leases, retry delays, frozen sender configuration and provider idempotency keys. Browsers cannot execute them. Provider acceptance is not a delivery guarantee, and external exactly-once delivery is not promised. There is no scheduled worker or automatic retry; an unsent job remains durable until an authorized action.

The default testing sender has recipient restrictions. Arbitrary recipients require a verified owned domain. A display-only contact address is not a verified sender identity.

## Configuration boundaries

Browser-safe values:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`
- Optional same-origin `VITE_AUTH_REDIRECT_URL`

Server-only values include provider API keys and optional sender/origin overrides. Configure Auth callbacks and allowed origins in the relevant provider and environment settings. Local development requires separately allowlisted URLs.

Never place private values in `VITE_*` variables, examples, source, logs or version control. CORS allowlists use exact origins; see [CORS origin contract](../docs/cors-origin-contract.md).

## Migrations

Migrations are reviewed forward changes. Do not reset hosted data, rewrite applied history, replay seed data or apply an unexamined migration to resolve uncertainty. Hosted changes require inspection and explicit approval. Current catalogue updates never rewrite historical order items.

See [local Supabase setup](local/README.md) for the disposable development environment.

## Local validation

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run typecheck:functions
npm.cmd run build
npm.cmd test
git diff --check
powershell.exe -NoProfile -ExecutionPolicy Bypass -File supabase/tests/run-local.ps1
```

The SQL runner uses a disposable, network-isolated local database with synthetic identities and fixture cleanup. It checks migrations, ownership denial, snapshots, repricing, zones, atomic conversion, idempotency and email leases. Never run the local SQL tests against hosted data. Emulated SQL and Auth checks are distinct from genuine browser and provider end-to-end testing.

## Remaining work

Remaining hardening includes verified sender-domain configuration, broader authenticated runtime testing and review of unproven profile/autofill behavior. A scheduled email retry worker is not planned.
