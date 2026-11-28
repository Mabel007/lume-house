# Staging CORS guidance

This document describes the safe pattern for supplemental staging CORS origins. It is general operating guidance and does not authorize a rollout or change any hosted configuration.

## Additive model

A supplemental staging allowlist is combined in memory with the existing configured origins. It does not retrieve, replace or overwrite the primary allowlist.

Supplemental entries are honored only in the non-production environment. Production and local runtimes ignore them.

Entries must be exact HTTP(S) origins:

- scheme, host and optional non-default port only
- no credentials, wildcard hostnames, paths, trailing slash, query or fragment
- malformed or empty entries grant nothing
- matching remains exact after trimming and deduplication

Existing commerce defaults and media behavior are retained. CORS permission does not grant authentication, RPC execution, role membership or row access.

## Change procedure

1. Confirm the intended environment and deployment before any hosted write.
2. Inspect existing allowlist metadata without printing or persisting its contents.
3. Stop if unexpected prior configuration exists; never overwrite it.
4. Add only the exact approved staging origins.
5. Keep production settings, email settings and unrelated secrets untouched.
6. Update the smoke-test expectation in the same change.
7. Run the available CORS checks and require a full pass.
8. Record the outcome using names and timestamps only.

No migration is required for an allowlist-only change. Deployments of affected functions, if needed, are separate reviewed operations and may produce temporarily inconsistent results while they roll out sequentially.

## Verification

Repository tests cover parser boundaries and function entry-point preflight/auth behavior without hosted credentials. Smoke checks verify deployed behavior with `OPTIONS` preflights and unauthenticated requests only; they do not create orders, send credentials or rewrite secrets on failure.

Automated checks are not a substitute for human browser acceptance. New manual cases remain unrun until separately executed and must keep their original status.

## Rollback principle

With separate rollback authorization, remove only the supplemental setting that was introduced. If it was already present unexpectedly, stop before making changes rather than overwriting it. Restoring an earlier code baseline requires its own reviewed verification; never reverse a database migration or alter unrelated settings as a side effect.

## Permanent safeguards

The canonical origin rules live in [cors-origin-contract.md](cors-origin-contract.md). Repository-level safeguards should:

1. Pin canonical environment identities and production-origin injection.
2. Fail closed when an environment target is missing, mismatched or production.
3. Verify deployed allowlists against the expected configuration using safe probes.
4. Keep smoke-test expectations in the same change as any allowlist edit.
