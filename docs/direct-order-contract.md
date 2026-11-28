# Direct-order contract

This document describes the database contract for a single-variant direct purchase. It is a functional contract for trusted backend integration; it does not add a browser flow, a deployed endpoint or a deployment by itself.

Direct purchases must use a dedicated, validated endpoint. They must never fall back to the older cart-oriented `place-order` handler with a mode flag.

## RPC

`public.place_direct_variant_order(p_request_id uuid, p_variant_id text, p_quantity integer, p_expected_quote jsonb, p_checkout jsonb)` is executable by `authenticated` only. It is not available to `PUBLIC`, `anon` or `service_role`, and it validates `auth.uid()` against a real Auth user. No ownership parameter or direct table-write grant is added.

A future Edge endpoint must validate the caller's JWT and invoke the RPC with the caller's identity. It must not place the order with service-role authority or trust a browser-supplied user ID.

## Quote and checkout input

For a new request, `p_expected_quote` must be exactly one object containing `product_id`, `variant_id`, `quantity` and `unit_price` values that match the current trusted variant quote.

- IDs and quantity describe purchase intent.
- The submitted price is used only to detect that the quote changed; it is never trusted as authoritative pricing.
- Missing, extra or incorrect fields are a permanent quote conflict.
- A non-object or null quote is an invalid checkout.
- `quantity` is a PostgreSQL integer from 1 to 99. An Edge adapter must reject fractional JSON quantities before invocation.
- Product identity is resolved from the variant; the browser cannot supply an independent product identity.

`p_checkout` uses the existing checkout fields: `full_name`, `email`, `contact_phone`, `payment_phone`, `provider`, `fulfilment`, `zone_id`, `street`, `area`, `city` and `instructions`.

- Phone values must already be normalized to `+232` with eight following digits; SQL does not perform the existing Edge normalization.
- Unknown fields never supply authority.
- Known contact and delivery fields must be strings or null, and existing required/null validation still applies.

## Result and order source

The RPC returns `{id, reference, total, currency, status, payment_status}`.

Direct orders use `checkout_source='direct'`; ordinary cart orders retain `bag`. The source is constrained, non-null and immutable even for trusted updates. Original item snapshots provide the immutable direct variant/quantity binding without a separate draft or receipt table.

## Validation parity

| Rule | Cart checkout | Direct purchase |
| --- | --- | --- |
| Identity | `auth.uid()` with an existing Auth user | Same |
| Serialization | Owner advisory lock, cart and catalogue locks, stock lock | Same owner lock; product/variant share locks, then stock-update lock; no cart access |
| Idempotency | Unique owner/request index; accepted cart replays before validation | Same unique index; accepted direct replays before quote, checkout and catalogue checks |
| Cross-source request reuse | Reserved for cart source | Both sources reject reuse with a permanent source conflict |
| Changed direct selection | Not applicable | Changed variant or quantity is a permanent selection conflict, including when the original catalogue becomes unavailable |
| Selection | All owned cart lines, maximum 100 | Exactly one supplied variant, quantity 1–99 |
| Active/currency/pricing | Active product and variant, NLE, current variant price | Same; quote mismatch is a permanent quote conflict rather than a cart change |
| Checkout | Bounded names/email, email pattern, normalized phones, provider/fulfilment enums | Same, plus explicit JSON scalar-type checks for known fields |
| Delivery | Case-insensitive Freetown, canonical snapshot, bounded street/area, instructions at most 500 characters | Same |
| Fees | Configured NLE minor-unit zone fees with trusted labels | Same; submitted fees and labels have no authority |
| Pickup | Zero fee with a Lumley/Freetown snapshot and omitted delivery fields | Same |
| Arithmetic | Big-integer subtotal with a signed-integer total bound | Same |
| Inventory | Tracked stock locked and checked; allocation/ledger transaction; untracked stock supported | Same; no reservation at draft or click time |
| Persistence | Order, items, job, stock and cart consumption are atomic | Order, one item, job and stock are atomic; no cart creation, promotion, read or mutation |
| History/payment | Immutable product/options/prices/fulfilment snapshots; placed/awaiting_payment; masked payer last4 | Same |
| Email | Durable job with later service-only delivery | Same job; the database contract sends no email |
| Profile | Defaults are independent and are not silently saved | No profile mutation |

Permanent source, selection and quote conflicts use stable error identifiers so an adapter can distinguish them from retryable validation or availability errors. A generic error must never permit minting a replacement request ID during uncertainty.

## Retry and uncertainty

The same owner, request ID, variant and quantity return the existing order without rechecking today's stock, price or checkout details. Invalid identity or selection parameter shapes are rejected first. Retrying with another source or selection conflicts with the accepted request.

An ordinary lookup returning no row does not prove an earlier request failed: an uncommitted transaction can still commit. Clients must preserve and retry the same request ID. Different IDs are distinct purchases. A direct client must retain source, selection and pending-owner context and must not call cart checkout completion for direct success.

## Permissions and compatibility

`SECURITY DEFINER` is required for the validated transaction and uses a fixed empty search path with qualified table references. Source protection is enforced by a trigger, not an editable browser field. Only trusted database code can insert order-source metadata.

Existing RLS policies and table-write privileges are unchanged. Tests should cover cart invariance, ownership, repricing, zone fees, snapshots, source conflicts, idempotency and atomicity whenever checkout rules change.

## Integration requirements

A safe rollout order is: reviewed migration, dedicated Edge endpoint, then separately approved UI. Applying the migration exposes an authenticated validated RPC, matching the existing RPC privilege model, even before an Edge endpoint exists. Keep source guards and recovery support during any UI rollback; do not remove order metadata or accepted orders.

The SQL tests use the repository's disposable local harness:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File supabase/tests/run-local.ps1
```

Hosted migration parity, live JWT/PostgREST behavior, client retry state and external email delivery remain separate integration gates. SQL decimal coercion at the PostgREST wire boundary also requires later integration testing.
