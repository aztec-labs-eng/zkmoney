# oidc-jwk-cron

Keeps the on-chain `OidcKeyRegistry` contract stocked with Google's and Apple's current JWKS so
email-paylink zkJWT proofs keep verifying. One worker, two modes:

- **Deployed (`ONE_SHOT=true`)** — EventBridge Scheduler fires a fresh ECS task hourly; the process
  runs a single sync and exits. Holds `ADMIN_SECRET_KEY` (registry operator) and pays sync txs via
  the PasswordFPC.
- **Local dev** — `pnpm start` runs a long-lived node-cron process (initial sync at boot, then
  hourly). `NETWORK=sandbox` exits immediately: sandbox deploys seed the registry via `deploy.ts`.

Operator scripts for manual registry maintenance:

```bash
pnpm script:update-jwk   # re-sync issuer JWKS now
pnpm script:remove-jwk   # remove a key
pnpm script:update-aud   # add an audience
pnpm script:remove-aud   # remove an audience
```

Scripts are network-aware: `NETWORK` picks the target (default sandbox), `ADDRESS_REGISTRY_URL`
points at the tier's registry (without it the constants default resolves the WRONG tier's
contracts), `ADMIN_SECRET_KEY` signs, and off-sandbox `FPC_PASSWORD` is required — txs pay via the
PasswordFPC, same rule as the cron. On staging, `update-aud` is dispatchable without local secrets
via the `Add OIDC aud (staging)` GitHub workflow.

This package also exports `OidcKeyRegistryServer`, the admin-side contract wrapper used by
`packages/backend`'s `deploy.ts` and the sdk integration tests.
