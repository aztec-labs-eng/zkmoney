# @obsidion/account-service

Obsidion's productionized **account-service** — the L1 ERC-4337 onboarding operator that lets an L2-native user claim and own their `Registry` name. Forked/productionized from oxide's test-only `@oxide/account-service` (#180).

Design: DESIGN.md §3.5 (backend services). The original productionization plan lives in the untracked local `docs/plans/` scratch area and is not part of the repo.

## Status

This package is being built **bottom-up, unblocked-first** (plan D3/Q1 rollout sequencing):

- ✅ **domain-signer (a2 path)** — the standalone EIP-712 `NameClaim` signer. Self-contained: needs only the `Registry` address, the `domainOwner` signer, and `buildNameClaimTypedData`. Includes the durable two-phase `domain_claims` ledger (§4.6) with a reservation lease (U5), per-device rate-limiting (§4.2), and the App-Attest gating middleware with the CAS counter hardening (§4.1).
- ✅ **paymaster + bundler (a1 gasless path)** — the op-allowlisted `OxidePaymaster` sponsor (durable one-shot `sponsorship_claims` ledger + per-device signup quota) and the single-EOA `handleOps` bundler + idempotent `deploy` (CREATE2 `OxideAccount`, advisory-locked per predicted account), enabled via `ENABLED_SERVICES=domain,paymaster,bundler`. The account is bootstrapped by a secp256k1 key that signs its own UserOps until the first r1 key is installed, so onboarding is a single sponsored `[userSignup, addAuthKey]` batch — the name claim and the first r1-key install land atomically, with no separate upgrade transaction. Three startup preflights fail closed: the EIP-7951 P-256 precompile, the bundler-EOA allowlist on the paymaster, and the paymaster's on-chain `signer` matching the operator sponsor key.
- ⏳ **production App-Attest verifier** — the cert-chain/OID/assertion verifier is an in-package port of the retired ens-gateway's AppAttestVerifier, gated on **Q4** (share the store vs scope per service). Under `IS_TEST_MODE` the gate is a pass-through, which is the locally-testable slice (plan D4).
- ✅ **X-session credential (browser path)** — the gate is credential-agnostic (`src/gating/credential.ts`): it owns the per-endpoint preimage binding and the CAS'd replay counter, and delegates possession to a `CredentialVerifier`. `app-attest` is iOS; `x-session` is browsers, which cannot do App Attest — an ECDSA P-256 signature over `sha256(preimage) || u32be(counter)` from a non-extractable key the browser mints, bound to an X account by `ENABLED_SERVICES=xauth` (OAuth 2.0 + PKCE, verifier held server-side). `OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS` defaults to `app-attest` alone, so this is opt-in per tier; both can run at once. The signup quota keys on the X ACCOUNT (`x_`‖base64url(sha256(id))), not the session, so rotating sessions buys no quota.
- ✅ **local-anvil harness e2e** (§5) — proves the full gasless flow end-to-end against `anvil --odyssey` (the EIP-7951 P-256 precompile at 0x100).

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

## Run (a1 gasless, live-dev)

The full onboarding path (domain + paymaster + bundler) against oxide's live-v4 `dev.json` (Sepolia). Copy `.env.example` and fill in the deployed addresses + operator keys:

```sh
cp .env.example .env             # edit: registry/factory/paymaster + operator keys
docker compose up -d                 # postgres:16-alpine
pnpm db:migrate
pnpm start                           # ENABLED_SERVICES=domain,paymaster,bundler
```

The service refuses to boot unless three environment invariants hold (all fail closed): the L1 chain exposes the EIP-7951 P-256 precompile, the bundler EOA is allowlisted on the paymaster, and the paymaster's on-chain `signer` equals the operator's paymaster-signer key. The allowlist is a one-time step from the paymaster owner:

```sh
cast send <OXIDE_ACCOUNT_PAYMASTER> "setBundlerAllowed(address,bool)" <BUNDLER_EOA> true \
  --rpc-url <OXIDE_ACCOUNT_L1_RPC_URL> --private-key <PAYMASTER_OWNER_KEY>
```

Operator keys are root keys (§4.7): a raw `*_PRIVATE_KEY` is refused outside `IS_TEST_MODE` unless `ALLOW_RAW_KEYS=true` — staging/prod use `*_KMS_KEY_ARN`.

## Fees, grant windows, async mode

| Env | Default | What it does |
| --- | --- | --- |
| `OXIDE_ACCOUNT_TIP_FLOOR_WEI` | 2 gwei | Minimum priority fee on bundler L1 txs (clamped to the tip cap). |
| `OXIDE_ACCOUNT_BASE_FEE_MULT_PCT` | 300 | Bundler maxFee = baseFee × this / 100 + tip, capped by `OXIDE_ACCOUNT_MAX_FEE_PER_GAS`. |
| `OXIDE_ACCOUNT_USEROP_TIP_FLOOR_WEI` | 1 gwei | Minimum `userOp.gasFees` tip the sponsor accepts (advertised on `/bundler/info`). |
| `OXIDE_ACCOUNT_USEROP_MAXFEE_FLOOR_WEI` | 2 gwei | Minimum `userOp.gasFees` maxFee. Defaults equal the fielded client's build defaults; raise per deployment only once clients read the advertised floor. |
| `OXIDE_ACCOUNT_PAYMASTER_VALIDITY_WINDOW_SECONDS` | 14400 | Sponsorship grant window (hours-scale so a spike never forces a re-sign). |
| `OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS` | 21600 | NameClaim window; boot fails closed unless it exceeds the paymaster window by 30 min — the Registry checks the deadline at execution, where a revert still burns paymaster deposit. |
| `OXIDE_ACCOUNT_ASYNC_ENABLED` | false | Honor `wait:false` on `/bundler/deploy` + `/bundler/bundle` (return at submission; 202 for bundle). Off = every request is legacy sync with a bounded (~20s) receipt wait. Keep off in production until a server-side driving loop exists. |

`GET /bundler/status?account=&nameHash=` (open, own per-IP limiter + short-TTL cache) returns chain-derived `{deployed, registered}` — the client resume poll target.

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
