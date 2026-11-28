# CORS origin contract

Exact-origin allowlisting applies to the browser-callable Lumé House Edge functions. This document describes which categories of browser origin may call the commerce and media functions and the security rules that must be preserved. It does not change hosted configuration.

Related implementation and verification live in `supabase/functions/_shared/cors.ts`, `scripts/cors-smoke.mjs` and `scripts/staging-target-guard.mjs`.

## 1. Canonical origins

| Role | Origin | Status |
| --- | --- | --- |
| Production storefront | `https://lume.najbuilds.com` | Canonical production origin. |
| Production Vercel alias | `https://lume-house-delta.vercel.app` | Stable production alias resolving to the same deployment. |
| Local development | `http://localhost:5173`, `http://127.0.0.1:5173`, `http://localhost:5174`, `http://127.0.0.1:5174` | Development fallback only. |
| Staging | Approved non-production stable alias configured for the staging environment | Must be explicitly allowlisted; not inherited from production. |

Per-deployment preview URLs are short-lived exceptions, not canonical origins. Do not add new ones merely because a deployment exists. Prefer a stable alias or custom domain that resolves to the intended deployment.

## 2. Environment separation

The allowlist is resolved from server-side settings. Production and non-production projects have separate allowlists:

- Production injects the canonical storefront origin in addition to configured production entries.
- Staging can add exact supplemental origins for approved previews.
- Local or unknown runtimes use only their configured local allowlist.
- A production origin is never injected into a staging or local runtime.
- Supplemental staging origins never affect production.

Rules:

1. No wildcards: `*`, `null` and `https://*.vercel.app` are never accepted.
2. No automatic preview authorization: existence of a deployment grants nothing.
3. No reflection: the request `Origin` is echoed only after exact membership succeeds.
4. No cross-environment secrets or credentials.
5. Exact match only: scheme, host and optional non-default port must match byte-for-byte. Trailing slashes, paths, queries, fragments, credentials, uppercase hosts and explicit default ports fail.
6. CORS is not authorization: an allowed origin still needs a valid JWT and owner/role checks.

### Platform JWT behavior

Authentication enforcement differs by function. Some handlers validate the JWT themselves and return their own unauthenticated response with the allowed origin echoed after CORS succeeds. Other functions are gated by the platform before handler code runs, so their unauthenticated response uses the gateway's shape and headers.

`OPTIONS` preflights are not JWT-gated, so browser preflight succeeds normally when the origin is allowed. Verification must assert the expected response shape for each function rather than assuming one generic 401 form.

## 3. Secret ownership

Allowlist values are server-side configuration. They are additive and must never be exposed in browser variables, source examples, logs or documentation. Local defaults apply only when no hosted allowlist is configured; a localhost CORS response from a hosted environment indicates a configuration problem.

Never print or persist allowlist values or digests. Use representative smoke checks to verify behavior.

## 4. Adding or removing an origin

1. Prefer an existing stable alias or custom domain; do not create a new domain for one deployment.
2. Verify that the alias resolves to the intended deployment.
3. Update the smoke-test expectation in the same change so expectation and configuration cannot drift.
4. Confirm the target environment before any hosted write.
5. Apply only the exact approved origin list for that environment, comma-separated and without trailing slashes.
6. Run the CORS smoke verification and require a full pass.
7. Record evidence by names and timestamps only.

Removal follows the same reviewed process. Never overwrite an existing allowlist whose previous contents were not inspected.

## 5. Fail-closed guidance

Treat a missing, empty or unexpected allowlist as a failure. Verification must reject wildcards, stale preview URLs, local fallback origins from hosted environments and origins that are not explicitly approved. Because changing runtime fallback behavior affects deployed functions, any such change requires its own reviewed deployment rather than an incidental documentation edit.
