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

## How onboarding works

The user has no ETH and no wallet yet, so this service is the party that vouches for them and pays. It holds three keys — `domainOwner` signs "this account may take this name", `paymasterSigner` signs "I will pay for exactly this operation", and the bundler EOA actually sends the transaction. Everything below exists to bound what those three signatures can be spent on: a valid sponsorship is a bearer instrument, so anyone holding one could otherwise burn the paymaster's EntryPoint deposit at gas cost.

The whole registration is **one sponsored UserOp**. Its `initCode` creates the account, and its ERC-7821 batch claims the name, installs the passkey, and publishes the XMTP binding — so there is no separate deploy to order first and no window where the account exists but the name was never claimed.

```mermaid
sequenceDiagram
  participant App as Wallet app
  participant AS as account-service
  participant DB as Postgres ledgers
  participant EP as EntryPoint v0.8
  participant F as OxideAccountFactory
  participant ACC as OxideAccount
  participant PM as OxidePaymaster
  participant REG as Registry

  Note over App,AS: 0. Device enrolment, once per install
  App->>AS: POST /attest with the Apple attestation
  AS->>DB: store keyId, public key, replay counter
  AS-->>App: keyId registered
  Note over App,AS: Every later mutating call carries an assertion over a per-endpoint preimage

  Note over App: 1. Derive the bootstrap k1 key from the wallet secret and the nameHash from the tag
  App->>F: predictAccountAddress of bootstrap
  F-->>App: the CREATE2 account address, whether or not it is deployed

  Note over App,REG: 2. Permission to take the name
  App->>AS: POST /domain/sign with keyId, nameHash, userAddress
  AS->>DB: reserve domain_claims, one live grant per device and name
  AS->>AS: sign the EIP-712 NameClaim with the domainOwner key
  AS->>DB: finalize, store the signature for verbatim replay
  AS-->>App: signature, nonce, deadline

  Note over App: 3. Build the op. Batch of userSignup, optional addAuthKey, setData
  Note over App: initCode is factory ++ deploy of bootstrap, and only while the account has no code — an op asking to create an address that already exists is rejected

  Note over App,REG: 4. Permission to spend our gas
  App->>AS: POST /paymaster/sponsor with keyId and the unsigned op, paymasterAndData empty
  AS->>AS: opAllowlist. batch shape, targets, selectors, zero value, gas caps, fee floor
  AS->>REG: getUser sender
  Note over AS,REG: A sender that already holds a user record can never complete userSignup
  AS->>DB: reserve sponsorship_claims keyed by the request fingerprint
  Note over AS,DB: Same request replays the stored grant. A different op on a live grant is refused
  AS->>REG: read the name owner
  AS->>PM: getHash of the op, validUntil, validAfter
  AS->>AS: sign the sponsorship with the paymasterSigner key
  AS-->>App: paymasterAndData, userOpHash, validUntil

  App->>App: adopt ONLY paymasterAndData, re-derive userOpHash, require it to equal the server's
  App->>App: sign that hash with the bootstrap k1 key

  Note over App,REG: 5. Relay
  App->>AS: POST /bundler/bundle with keyId and the signed op
  AS->>AS: opAllowlist again on the full op, now including the paymaster gas slice
  AS->>EP: handleOps from the bundler EOA
  EP->>F: create the sender from initCode
  F->>ACC: CREATE2 deploy at the predicted address
  EP->>ACC: validateUserOp, bootstrap k1 signature over userOpHash
  EP->>PM: validatePaymasterUserOp
  Note over EP,PM: Recovers our signature against the on-chain signer and requires an allowlisted tx.origin
  EP->>ACC: execute the batch
  ACC->>REG: userSignup, NameClaim checked against domainOwner and the deadline
  ACC->>ACC: addAuthKey installs the passkey, setData writes the XMTP binding
  EP-->>AS: UserOperationEvent success
  AS-->>App: txHash and success
  App->>REG: read the name owner until it resolves to the account
```

Two properties carry most of the weight. The **op allowlist** (`src/services/opAllowlist.ts`) is a neutral module called by both the sponsor and the relay, so sign-time and relay-time validation can never drift; it accepts only a `userSignup`-led batch in one of four shapes, or a lone `updateUserL2Address`, and caps every client-controlled gas field. The **claim ledgers** (`src/stores/PgClaimStore.ts`) make each signature one-shot and durable: a retry replays the stored grant rather than minting a second one. The client's re-derivation of `userOpHash` before signing is the third — adopting only `paymasterAndData` and requiring the hash to match proves the server swapped no field the client didn't send.

### What gets refused

| Where | Refusal | Answer |
| --- | --- | --- |
| credential gate, all mutating routes | no assertion, wrong preimage, replayed counter, or a keyId the credential does not own | 401 |
| op allowlist | not a sanctioned batch shape, wrong target or selector, non-zero value, over-cap gas, or a different paymaster named | 400 |
| sponsor | client submitted a non-empty `paymasterAndData` — the server sets its own gas | 400 |
| sponsor | `userOp.gasFees` under the advertised floor. The body carries `requiredMaxFeePerGas` so the client rebuilds once | 400 |
| sponsor | the sender already holds a Registry user record, so the op is doomed to revert | 400 |
| sponsor and domain | a different live grant already exists for this device and name | 409 |
| sponsor | the name is already claimed on-chain | 409 |
| bundler | a different op already occupies this account nonce | 409 |
| bundler, async | the grant lapsed before the op mined. Carries `reason: grant_expired`, on which the client drops the dead op and re-signs — expiry is decided here in block time, so the client cannot tell from its own clock | 409 |
| sponsor and domain | attempts exhausted, per-device signup quota spent, or the per-IP onboarding limiter | 429 |
| bundler | handleOps reverted, or the op mined with `success` false and the deposit was charged | 502 |
| bundler, legacy sync | submitted but not mined inside the bounded wait. Retry-After is set | 503 |
| any route | claim or sponsorship ledger unavailable | 503 |
| freeze gate | emergency freeze on. Reads stay live | 503 |
| boot | no P-256 precompile, bundler EOA not allowlisted, or paymaster signer mismatch | refuses to start |

### Async mode

With `OXIDE_ACCOUNT_ASYNC_ENABLED=true` the relay stops blocking on a receipt: HTTP only journals the op, and a single leased driver carries it to completion. This is what keeps a base-fee spike from 504-ing a registration that actually mined, and what lets the `@tag` finish resolving while the owner's app is closed.

```mermaid
sequenceDiagram
  participant App as Wallet app
  participant AS as account-service HTTP
  participant J as inflight_ops journal
  participant DRV as RegistrationDriver
  participant EP as EntryPoint v0.8

  Note over App,AS: Steps 0 to 4 are unchanged. Only the relay differs
  App->>AS: POST /bundler/bundle with wait=false
  AS->>AS: opAllowlist, then dedupe on userOpHash and on the account nonce
  AS->>J: journal the op, drive_until is the grant deadline minus a margin
  AS-->>App: 202 pending
  App->>App: persist the pending record and continue to the tutorial as success

  Note over DRV: One task holds a Postgres advisory lease and is the only user of the bundler EOA nonce
  DRV->>J: load open rows
  DRV->>DRV: sign at the current fee floor
  DRV->>J: journal the send BEFORE broadcasting it
  DRV->>EP: broadcast handleOps
  Note over DRV,EP: Unmined past replaceAfterSec is re-priced on the same nonce, RBF
  Note over DRV,EP: At drive_until a bumped self-transfer cancels the nonce so one stuck op cannot wedge the stream
  DRV->>J: close the row from the receipt. mined, failed, or expired

  Note over App,AS: Resume runs on app open, on foreground, and on a poll
  App->>AS: GET /bundler/status with account and nameHash
  AS-->>App: chain-derived deployed and registered
  Note over App: registered closes the record confirmed. A different owner closes it taken
  App->>AS: POST /bundler/bundle with the persisted op VERBATIM
  Note over App,AS: A rebuild would change the sponsor fingerprint and conflict with its own grant
```

`sign then journal then broadcast` is the load-bearing order: a crash mid-send loses nothing, and boot reconciliation rebroadcasts — or same-nonce-replaces, if the journaled fees fell under the floor — exactly what was in flight. Terminal state is always decided by receipts and `getCode`, never by the journal alone. A lost lease flips health to 503 so the orchestrator restarts the task rather than letting a second nonce user appear.

Client side: `startOxideRegistrationSession` and `resumeOxideRegistration` in `packages/front-core/src/oxide/oxideRegistration.ts`, over `PendingRegistrationStore`.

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
| `OXIDE_ACCOUNT_ASYNC_ENABLED` | false | Honor `wait:false` on `/bundler/deploy` + `/bundler/bundle` (return at submission; 202 for bundle). Off = every request is legacy sync with a bounded (~20s) receipt wait. |
| `OXIDE_ACCOUNT_SPONSOR_MAX_BASE_FEE_WEI` | 10 gwei on mainnet, else 0 (off) | Above this L1 base fee the service takes on no new sponsorship spend and the driver holds — the cost ceiling per onboarding. 10 gwei ≈ $19 of L1 gas at ~825k gas and ETH ≈ $1900. Size it from multi-day base-fee percentiles at cutover. Boot rejects a value with no fee headroom under `OXIDE_ACCOUNT_MAX_FEE_PER_GAS`. |
| `OXIDE_ACCOUNT_GAS_GATE_RETRY_AFTER_SEC` | 300 | `Retry-After` on a `gas_too_high` refusal. Multi-minute on purpose: a 30s hint on an hours-long condition invites retry-hammering. |

`GET /bundler/status?account=&nameHash=` (open, own per-IP limiter + short-TTL cache) returns chain-derived `{deployed, registered}` — the client resume poll target.

## Layout

```
app.ts                       createApp(config) factory + guarded main()
src/config.ts                loadConfig(): AccountServiceConfig
src/signers/OperatorSigner   KMS-or-privkey signer (privkey wired; KMS pending §4.7)
src/services/domain/         a2-capable standalone NameClaim signer
src/services/opAllowlist.ts  Tier-A op allowlist, shared by sponsor + relay
src/services/paymaster/      sponsorship signer over the one-shot ledger
src/services/bundler/        relay + chain-derived status + RegistrationDriver/DriverL1
src/gating/                  credential gate (app-attest + x-session verifiers) + freeze + rate limiting
src/stores/                  PgAppAttestStore (CAS) + PgClaimStore (domain_claims) + PgInflightStore
src/db/                      pool + migrate + migrations
src/middleware/validation    zod validateRequest
```
