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
the version the document's `current` names, so they cannot disagree with each other or with
`NETWORK`. `CONFIG_VERSION` optionally pins a different version — for a cron that must not move
mid-incident — and the pin covers the node URL and the contract snapshot together, never one
without the other.

The two variables only catch a mixup if they have independent sources. In `iac`, the URL comes from
`config_profile_id` (an operator knob: which document to fetch) while the expected id comes from the
tier's own identity — so repointing a tier at another profile fails at boot instead of quietly
succeeding. Wiring both from one input would make the check confirm itself.

`OBSIDION_TIER` selects the tier under the cron's consumer-specific `/obsidion/<tier>/oidc-jwk-cron/` secrets namespace; it plays no part in which profile the cron accepts.

Locally, serve the shipped profiles and point at them:

```bash
pnpm --prefix ../config-service start   # localhost:8083
CONFIG_PROFILE_URL=http://localhost:8083/profiles/staging-v6.json \
CONFIG_EXPECTED_PROFILE_ID=staging-v6 NETWORK=testnet pnpm start
```

Operator scripts for manual registry maintenance:

```bash
pnpm script:update-jwk   # re-sync issuer JWKS now
pnpm script:remove-jwk   # remove a key
pnpm script:update-aud   # add an audience
pnpm script:remove-aud   # remove an audience
```

Scripts resolve from the same config profile the cron does, through the same `resolveProfileBoot`,
so a script cannot act on a different tier than the cron it operates on: `CONFIG_PROFILE_URL` and
`CONFIG_EXPECTED_PROFILE_ID` are both required and both fatal on mismatch, and `NETWORK` is the
third side of that check. `ADMIN_SECRET_KEY` signs, and off-sandbox `FPC_PASSWORD` is required — txs
pay via the PasswordFPC, same rule as the cron.

On staging, `update-aud` is dispatchable without local secrets via the `Add OIDC aud (staging)`
GitHub workflow. It reads the profile pair from the repository variables
`STAGING_CONFIG_PROFILE_URL` and `STAGING_CONFIG_EXPECTED_PROFILE_ID` — seed the first from the app
root's `config_service_profiles_base_url` output plus `staging-v5.json`, and the second as the literal
profile id the tier accepts. That id is authoritative rather than derived: deriving both from one
input would make the runtime comparison confirm itself.

`OidcKeyRegistryServer` is owned by the SDK contract-interaction layer and published through `@obsidion/sdk/backend`; this worker consumes that public backend entry point and never loads the broad SDK root.
