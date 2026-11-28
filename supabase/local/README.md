# Local Supabase environment

This environment runs the application against a disposable local Supabase stack. It is for development and testing only and never links to a hosted project.

First use may download official Docker images; allow downloads to finish. If a download fails, retry without changing unrelated services or system networking.

## Requirements

- Docker Desktop with the Linux engine running
- Node.js 22.12+
- Repository dependencies installed with `npm ci`

The scripts invoke a pinned Supabase CLI through `npx`; no global install is needed. An optional `LOCAL_SUPABASE_CLI` variable can select an already verified binary of the same version.

## Start

Run these commands from the repository root:

1. `node supabase/local/start.mjs`
2. In a second terminal: `node supabase/local/edge.mjs` (leave running for checkout)
3. In a third terminal: `node supabase/local/app.mjs` (leave running)

Do not use `supabase start`, `stop`, `reset` or remote database commands directly for this environment.

## Local endpoints

- Application: http://127.0.0.1:5188
- Local sign-in helper: http://127.0.0.1:5188/supabase/local/auth.html
- Studio: http://127.0.0.1:54323
- Auth mail capture: http://127.0.0.1:54324
- API: http://127.0.0.1:54321
- PostgreSQL: `127.0.0.1:54322`; shadow port `54320` is reserved
- Auth helper: loopback `5190`; Edge inspector port `8083` is reserved

The sign-in helper creates synthetic local Auth identities for customer and admin testing. Identities are local test data only; production Google sign-in is unchanged. The helper is excluded from the production build. Do not paste credentials into chat or logs.

The app receives only local public URL and key values. The Edge process uses a generated local environment with an empty email API key, so orders persist with queued confirmations and no external email is sent. Payment selection remains metadata, never real payment.

## Stop and data handling

When finished, press Ctrl+C in the app and Edge terminals, then run:

```powershell
node supabase/local/stop.mjs
```

The stop command verifies a local ownership marker before stopping the frontend or helper and only stops containers with the expected project label. Volumes, networks and data remain; no prune is performed. After a reboot, repeat the start steps. Do not stop unrelated services.

The bootstrap copies repository migrations and reviewed catalogue data into an ignored, unlinked local workspace. Generated state belongs only in the ignored local stack directory. It never loads hosted data or weakens media protections.

## Validation and limits

Local checks cover migrations, Auth/API ownership, checkout, order history, stock, idempotency and email-queue behavior. They are not browser evidence and do not prove provider delivery or payment settlement.

Human browser checks remain required for session restore, sign-out and account switching, customer/admin access boundaries, catalog and order workflows, cart merging, checkout details, responsive layout, keyboard/focus behavior and removal of private data. Keep staging and production projects separate, and never claim payment success or email delivery from this environment.
