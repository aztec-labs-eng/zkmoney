# @obsidion/account-service

Obsidion's productionized **account-service** — the L1 ERC-4337 onboarding operator that lets an L2-native user claim and own their `Registry` name. Forked/productionized from oxide's test-only `@oxide/account-service` (#180).

Design: [`docs/plans/2026-06-26-002-design-account-service-productionization-plan.md`](../../../docs/plans/2026-06-26-002-design-account-service-productionization-plan.md).

## Status

This package is being built **bottom-up, unblocked-first** (plan D3/Q1 rollout sequencing):

- ✅ **domain-signer (a2 path)** — the standalone EIP-712 `NameClaim` signer. Self-contained: needs only the `Registry` address, the `domainOwner` signer, and `buildNameClaimTypedData`. Includes the durable two-phase `domain_claims` ledger (§4.6) with a reservation lease (U5), per-device rate-limiting (§4.2), and the App-Attest gating middleware with the CAS counter hardening (§4.1).
- ⏳ **paymaster + bundler (a1 path)** — deferred behind **Q1** (oxide intent: is `OxideAccount` mandatory? does a meaningfully-lighter a2 preserve user ownership?). The modular `ENABLED_SERVICES` structure layers them on without re-architecting.
- ⏳ **production App-Attest verifier** — the cert-chain/OID/assertion verifier is a port of `ens-gateway/src/services/AppAttestVerifier.ts`, gated on **Q4** (share the store vs scope per service). Under `IS_TEST_MODE` the gate is a pass-through, which is the locally-testable slice (plan D4).
- ⏳ **local-anvil harness e2e** (§5) — the centerpiece test; lands with the a1 path.

## Run (domain-signer, local)

```sh
docker compose up -d                 # postgres:16-alpine
pnpm db:migrate                      # apply 001/002
ENABLED_SERVICES=domain \
IS_TEST_MODE=true \
OXIDE_ACCOUNT_CHAIN_ID=31337 \
OXIDE_ACCOUNT_REGISTRY=0x... \
OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY=0x... \
  pnpm start
```

```sh
curl -s localhost:5060/health
curl -s localhost:5060/domain/info
curl -s -X POST localhost:5060/domain/sign \
  -H 'content-type: application/json' \
  -d '{"keyId":"dev","nameHash":"0x...","userAddress":"0x..."}'
```

Under `IS_TEST_MODE=true` the App-Attest gate is bypassed; outside test mode every mutating endpoint requires an `x-app-attest-assertion` header (and the production verifier, pending Q4).

## Layout

```
app.ts                       createApp(config) factory + guarded main()
src/config.ts                loadConfig(): AccountServiceConfig
src/signers/OperatorSigner   KMS-or-privkey signer (privkey wired; KMS pending §4.7)
src/services/domain/         a2-capable standalone NameClaim signer
src/gating/                  appAttest (CAS) + rate-limiting middleware
src/stores/                  PgAppAttestStore (CAS) + PgClaimStore (domain_claims)
src/db/                      pool + migrate + migrations
src/middleware/validation    zod validateRequest
```
