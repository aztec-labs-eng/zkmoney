# oidc-jwk-cron

Keeps the on-chain `OidcKeyRegistry` contract stocked with Google's and Apple's current JWKS so
email-paylink zkJWT proofs keep verifying. One worker, two modes:

- **Deployed (`ONE_SHOT=true`)** — EventBridge Scheduler fires a fresh ECS task hourly; the process
  runs a single sync and exits. Holds `ADMIN_SECRET_KEY` (registry operator) and pays sync txs via
  the PasswordFPC.
- **Local dev** — `pnpm start` runs a long-lived node-cron process (initial sync at boot, then
  hourly). `NETWORK=sandbox` exits immediately: sandbox deploys seed the registry via `deploy.ts`.

## Config

The cron boots from a config profile: `CONFIG_PROFILE_URL` names the document, and
`CONFIG_EXPECTED_PROFILE_ID` is the id that document must declare. Both are required — there is no
default, because a default would be some tier's config, and writing JWKs into the wrong tier's
registry is the failure this exists to prevent. The node URL and every contract address come from
the profile's live (highest) version, so they cannot disagree with each other or with `NETWORK`.

The two variables only catch a mixup if they have independent sources. In `iac`, the URL comes from
`config_profile_id` (an operator knob: which document to fetch) while the expected id comes from the
tier's own identity — so repointing a tier at another profile fails at boot instead of quietly
succeeding. Wiring both from one input would make the check confirm itself.

`OBSIDION_TIER` selects the AWS secrets namespace `loadSecretsIntoEnv` reads `ADMIN_SECRET_KEY`
from; it plays no part in which profile the cron accepts.

Locally, serve the shipped profiles and point at them:

```bash
pnpm --prefix ../config-service start   # localhost:8083
CONFIG_PROFILE_URL=http://localhost:8083/profiles/staging-v5.json \
CONFIG_EXPECTED_PROFILE_ID=staging-v5 NETWORK=testnet pnpm start
```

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
