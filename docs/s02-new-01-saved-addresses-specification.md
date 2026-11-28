# Saved addresses — product specification

Saved addresses let customers store reusable delivery addresses for checkout. Entry is manual; the application does not detect, geocode or infer addresses automatically.

## Product requirements

1. **Storage**
   - A customer can save at most five addresses.
   - Each address contains a label, street, area, city and derived zone.
   - Labels are `Home`, `Work` or a custom label of at most 20 characters.
   - One address can be marked as the default.

2. **Address management**
   - Create a new address by manual entry.
   - List saved addresses and read a single address.
   - Edit address details or the label.
   - Delete an address with confirmation.
   - Mark an address as the default.

3. **Checkout integration**
   - Select a saved address during checkout.
   - Pre-fill delivery fields from the selected address.
   - Save a new address while checking out.
   - Enter a one-time address without saving it.
   - Changing checkout edits never silently rewrites profile defaults.

4. **Validation**
   - Street, area and city are required and bounded to 200 characters each.
   - Delivery is limited to supported Sierra Leone locations.
   - The zone is derived from area/city using existing zone logic.
   - Unsupported areas are rejected with a clear message.

5. **Security and privacy**
   - Access is owner-scoped with RLS on the customer identifier.
   - No customer can read, update or delete another customer's address.
   - Address data is current intent, not an immutable order snapshot.
   - Any audit logging is a separate reviewed decision, not an implicit feature.

## Non-functional requirements

- Address lists should load promptly and checkout pre-fill should be immediate, without repeated per-row queries.
- Keyboard navigation, screen-reader labels for address cards and focus management for dialogs/forms are required.
- The address list is mobile-first with touch-friendly edit/delete controls and a collapsible form on small screens.
- Empty, loading, error and limit-reached states must be explicit.

## Data model

A saved-address record contains:

| Field | Rule |
| --- | --- |
| `id` | Stable address identifier |
| `customer_id` | Authenticated owner identifier |
| `label` | `Home`, `Work` or custom label, 1–20 characters |
| `street_address` | Required, 1–200 characters |
| `area` | Required, 1–200 characters |
| `city` | Required, 1–200 characters |
| `zone_id` | Derived from area/city using the existing zone configuration |
| `is_default` | At most one default per customer |
| `created_at`, `updated_at` | Reliability metadata |

Database enforcement includes a maximum of five addresses per customer, one default per customer, an index for owner lookup and RLS policies for select, insert, update and delete. Public and anonymous access are revoked; only authenticated owners can act on their own records.

## Behavior notes

- When a saved address is selected, checkout uses a snapshot of its delivery fields; later edits to the saved address do not rewrite placed orders.
- Selecting a different edit target initializes the form from that address rather than retaining stale fields.
- Failed reads hide misleading count and controls and offer a safe retry that does not replay a failed mutation.
- Superseded reads and mutations from an earlier session or account must not overwrite current state.
- Deletion requires confirmation and preserves focus on an appropriate heading or control.

## Verification expectations

Coverage should include creation, listing, editing, deletion, default handling, the five-address limit, owner isolation, unsupported-area rejection, checkout pre-fill, one-time addresses, session changes, failed-read recovery and accessibility behavior. Verification uses isolated test data only.
