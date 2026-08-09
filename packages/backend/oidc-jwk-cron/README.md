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

This package also exports `OidcKeyRegistryServer`, the admin-side contract wrapper used by
`packages/backend`'s `deploy.ts` and the sdk integration tests.
