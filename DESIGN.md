# Obsidion Wallet — Technical Design

Aztec-based privacy wallet. Mobile-first (full PXE on-device with native ZK proving), backed by a small fleet of Express services and a Solidity L1 bridge.

- **Aztec SDK:** `v4.3.0-nightly.20260513`
- **Default network:** testnet (`v4.testnet.rpc.aztec-labs.com`)
- **Repo layout:** strict layered monorepo, six on-tree layers (`core → contracts → sdk → front-core → wallet-mobile`) plus backend services and `l1-bridge` (Solidity + TS).
- **This doc reflects branch `alpha`.** Cross-impl parity vectors and the selector-parity gates referenced in some commits live on `mitch/match-oxide-interface` and are not yet on `alpha`.

---

## 1. High-Level Overview

### What the product is

A privacy-preserving wallet that lets a user:

1. Hold ERC-20 value as **private notes on Aztec L2** (USDC, EURC, etc.).
2. **Deposit from L1** by sending tokens to a counterfactual SIPA address resolved for the recipient; oxide's relayer sweeps and the wallet lazy-claims on L2 (§2.4, §3.4.4). The user needs neither L1 gas nor L1 secrets.
3. **Withdraw to L1** through the same portal.
4. **Send to humans, not addresses** — via human-readable tags (`alice.zk.money`), email, X/Twitter handle, or zkPassport-attested name. Recipients claim via JWT, zkTLS, or zkPassport proofs.
5. **Pay L2 fees without holding L2 gas** — via either a simple sponsor FPC or the Obsidion FPC, which sponsors transactions in exchange for an App Attest-verified device approval (signed by the backend) or a zkPassport-cert-chain recursive proof.
6. **Recover from a lost passkey** using the master secret key stored in iCloud Keychain.

The wallet is "mobile-first": packaging treats the iOS app as the primary runtime. Backend services exist only to perform tasks that are either impossible from-device (L1 sweeping, tag DNS, email JWK rotation) or expensive (CCIP-Read stealth address generation, fee-payer rate limiting).

### What it is not

- **Not a custodian.** No backend has user signing keys. Every backend can refuse or delay service; none can move funds.
- **Not a chain.** Aztec is the rollup. This repo wraps it.
- **Not Android.** iOS only today (15.1+, ARM64).

### Major moving parts

| Part                             | Role                                                                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@obsidion/core`                 | Leaf types + constants (`Network`, contract names, service ports, AUTO-GEN'd App Attest VK base64).                                                          |
| `@obsidion/contracts`            | Noir contract sources + codegen output + `ContractService` artifact loader.                                                                                  |
| `@obsidion/sdk`                  | Direct contract callers: `ObsidionAccountEntrypoint`, `TokenService`, `PaylinkService`, `IdentityRegistryService`, `ClientFeeService`. |
| `@obsidion/front-core`           | Storage adapters, HTTP service clients, in-memory aggregators, React hooks. No contract calls of its own.                                                    |
| `@obsidion/proving-progress`     | Standalone `EventEmitter` consumed by SDK + mobile UI to drive proving-stage UI.                                                                             |
| `packages/l1-bridge`             | Solidity contracts (`EnrollmentPortal`; the CREATE2 stealth set is deleted) + TS utils (derivation/hash, `TEEPortalAbi` mirror, local test-harness deploys). |
| `packages/backend/*`             | Five Express services (address-registry, paylinkStorage, email-registry, fees, account-service). The ens-gateway and bridge-relayer packages were deleted with the legacy-stack decommission, and their staging deployments (ECS, DNS, KMS keys, CloudFront, DBs) have now been removed too.                                                  |
| `packages/mobile/wallet-mobile`  | Nested pnpm workspace. React Native + Expo + SwiftUI native screens + JSI Rust prover/simulator + on-device SQLite PXE store.                                |
| `packages/mobile/{aztec,noir}/*` | Forks of `@aztec/{foundation,bb.js,noir-acvm_js,noir-noirc_abi,simulator}` that replace WASM with JSI Rust.                                                  |

---

## 2. Core Protocol

This section describes every flow end-to-end: who signs what, what is checked, and where trust lives. Edge cases are called out inline.

### 2.1 Account model — `ObsidionAccountAlpha`

A non-modular Aztec account contract with inline signature verification (the older modular design delegated to module contracts and cost ~107k extra gates per tx).

**Entrypoints (in `packages/contracts/contracts/alpha/`):**

| Entrypoint                     | Purpose                                                                  |
| ------------------------------ | ------------------------------------------------------------------------ |
| `entrypoint`                   | Normal tx.                                                               |
| `entrypoint_with_intent`       | Tx that also authorizes an authwit.                                      |
| `entrypoint_setup`             | First tx of an account: initializes + enables first key + validates sig. |
| `entrypoint_setup_with_intent` | Setup + authwit in one call.                                             |
| `entrypoint_cancel`            | Cancel an in-flight mempool tx by burning its `tx_nonce`.                |
| `enable_key(x, y)`             | Add a new pubkey post-initialization; self-call only.                    |
| `recover_account(...)`         | Re-enable a fresh pubkey by proving knowledge of the master secret key.  |

**Storage:**

- `enabled_keys: Map<Field, SinglePrivateImmutable<BoolNote>>` — keyed by `poseidon2(pubkey_x_packed, pubkey_y_packed)` with `DOM_SEP__ALPHA_KEY_ID`.
- `is_initialized: SinglePrivateImmutable<BoolNote>`.
- `intents_hashes: Map<Field, SinglePrivateImmutable<BoolNote>>` for authwits.

**Signatures (`AUTH_TYPE` from `@obsidion/core/constants`):**

| Auth                                                | When                                                                              |
| --------------------------------------------------- | --------------------------------------------------------------------------------- |
| `WEB_AUTHN` (P-256, domain-bound to `obsidion.xyz`) | Production.                                                                       |
| `ECDSA_K256`                                        | Test mode (`EXPO_PUBLIC_IS_TEST_ACCOUNT=true`) — no biometrics, used for Maestro. |
| `SCHNORR`, `MULTISIG`                               | Reserved; not wired in alpha.                                                     |

**Witness layout (inline verifier):**

```
[0..31]  pub_key_x          // 32 bytes
[32..63] pub_key_y          // 32 bytes
[64..]   signature + auth-scheme-specific suffix
```

The account verifies the signature directly against the witness pubkey, then asserts that pubkey is enabled (its `key_id` exists in `enabled_keys`).

**Edge case: setup vs entrypoint.** `entrypoint_setup` is the *only* path that can flip `is_initialized` and enable the first key. Subsequent calls to `entrypoint_setup` will fail because `is_initialized` cannot be written twice. There is a matching `recover_account_setup` for accounts that were never initialized — needed because a user can lose their passkey before ever sending a tx.

#### 2.1.1 Recovery via master-secret-key derivation

Problem: passkeys are domain-bound. If `obsidion.xyz` is unreachable (or the user's iCloud Keychain doesn't have the passkey on a new device), the user cannot sign. They *can*, however, still have the master secret key (stored in iCloud Keychain on the original device; the master key has its own backup path).

Derivation chain (off-circuit, in TypeScript):

```
master_secret_key
  ├── SHA-512 → nsk_m   →  npk_m   (nullifier secret/public)
  ├── SHA-512 → ivsk_m  →  ivpk_m  (incoming viewing)
  ├── SHA-512 → ovsk_m  →  ovpk_m  (outgoing viewing — low sensitivity)
  └── SHA-512 → tsk_m   →  tpk_m   (tagging — negligible sensitivity)
```

`recover_account` takes `(ovsk_m, tsk_m)` as secret scalars and `(npk_m, ivpk_m)` as public-key *hints*. In-circuit:

1. Derive `ovpk_m = G * ovsk_m`, `tpk_m = G * tsk_m` (fixed-base scalar mul).
2. Recompute `AztecAddress::compute({npk_m, ivpk_m, ovpk_m, tpk_m}, partial_address)`.
3. Assert it equals `self.address`.
4. `_enable_key(new_pub_key_x, new_pub_key_y)`.

Step 2 transitively proves knowledge of the master secret: only someone who can derive `ovsk_m` and `tsk_m` can produce an address that matches.

**Trust assumption:** the master secret never leaves the device. The mobile app gates reads of it behind Face ID (`MobileAlphaAuthService` → `SecureKeys.*` JSI bindings → iOS Keychain). In test mode it sits in plain `AsyncStorage` — that is why a release build refuses to run with `IS_TEST_ACCOUNT=true`.

### 2.2 Fee payment

L2 transactions pay fees in "fee juice". The wallet uses one of two fee-payment contracts (FPCs), chosen at tx-build time by `ClientFeeService`.

#### 2.2.1 SponsorFPC (simple)

The vanilla Aztec sponsor pattern. The FPC pays fees unconditionally on behalf of any caller. Used in dev/simulator mode and as a fallback. Configured via `EXPO_PUBLIC_USE_SPONSOR_FPC=true`.
NEVER TO BE AVAILABLE IN PRODUCTION 

#### 2.2.2 ObsidionFPC with `fee_entrypoint_sponsor_zk` 

Goal: same outcome, no backend in the loop. The device proves it owns a Grumpkin private key bound to a zkPassport-attested certificate chain rooted in a trusted CA.

Per-tx the FPC verifies:

1. `gas ≤ max_fee`.
2. `tpkMHash` derived from `msg_sender()` matches the one bound in the proof.
3. `certChainVkeyHash ∈ trusted_vkeys` (delayed-mutable list).
4. `rootCaHash ∈ trusted_roots` (delayed-mutable list).
5. Recursive UltraHonk proof of the cert chain (500 Fields).
6. Grumpkin pubkey is on-curve.
7. Date freshness: `date == pack_date(anchor_date)` and within 1 hour.
8. Schnorr signature over `Poseidon2WithSeparator([date, tx_index, tpkMHash], selector)` with the user's Grumpkin pubkey.
9. Emit the same nullifier shape for replay protection.

Two entrypoint shapes:

- `fee_entrypoint_sponsor_zk` — user's account is at the top of the stack and drives execution; FPC pays in setup phase.

**Sensitivity:** the device cache holds the Grumpkin private key and the cert chain proof; both are loaded from secure storage per-session.

### 2.3 Paylink — three flavors

A paylink lets a sender escrow tokens against an off-chain identity claim. All three flavors share a pipeline:

1. **Sender** computes a flavor-specific commitment to the recipient identity.
2. Deploys a small per-paylink escrow contract via `PaylinkService`. The constructor takes `(amount, commitment_hash, token, [registry,] from_claimable, until_claimable)` and emits a private log containing the ciphertext payload.
3. Generates a sharable URL: `https://claim.zk.money/{contentHash}#{aesKey}`. The blob is AES-128-CBC encrypted with `SHA-256`-derived key and stored ephemerally in `paylinkStorage:5020`.
4. **Recipient** opens the link, fetches and decrypts the payload, reconstructs the escrow contract address.
5. Recipient calls `claim(...flavor_proof...)`. The contract verifies the flavor proof commits to the recipient's identity, nullifies the paylink note (marking it "claimed"), and transfers tokens to the recipient.

| Flavor                      | Identity → commitment                                                          | Claim proof                                          | Registry contract?       |
| --------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------- | ------------------------ |
| **Email** (`sendToEmail`)   | `poseidon2(email_bytes)`, `EMAIL_LEN = 64`                                     | Google JWT (signed by Google JWK; rotated ~6h)       | Yes (`emailRegistry`)    |
| **zkpName** (`zkpEscrow`)   | `getDiscloseParameterCommitment(mask, "LASTNAME<<FIRSTNAME")` (zkPassport MRZ) | zkPassport outer-circuit proof bundle                | Yes (`identityRegistry`) |
| **Twitter** (`twitter_tls`) | `sha256("\"username\"")`                                                       | zkTLS attestation over a signed Twitter API response | No                       |
| Direct                      | 0                                                                              | N/A                                                  | No                       |

**Refunds:** the constructor takes `from_claimable` and `until_claimable` timestamps. If the recipient never claims, the sender can claim back after `until_claimable`.

**Claim status model:** "claimed" is *not* a stored bit. It's `nullifierExists(paylinkNullifier)` — derived from the nullifier tree. This prevents double-claim trivially.

**What `paylinkStorage` knows:** the existence and timing of links, plus the AES-encrypted payload (which it cannot decrypt without the URL fragment).

**Pending follow-ups** documented in `docs/paylink/`:

- `PaylinkService.getClaimService()` currently routes only `twitter`.
- `CONTRACT_CLASS_IDS` has placeholders for non-twitter flavors.

### 2.4 L1↔L2 token bridge

CEX-style deposits: the user transfers tokens to an L1 address; everything else is automated. The live flow is SIPA (§3.4.4); the retired CREATE2 stealth flow is described below for reference.

> **Transitional (lazy-claim migration):** the relayer-side L2 claim is retired — upstream removed the explicit `asserted_token.claim` entrypoint in favor of **wallet-side lazy-claim**: the SDK records an L1 deposit as an `UnclaimedDeposit` (via `store_unclaimed_deposit`) and absorbs it on the recipient's first transfer/withdraw. The relayer sweep/claim flow described below fails closed pending its Track 2 (SIPA) replacement.

> **Removed from this branch.** The Obsidion-side CREATE2 stealth deposit infrastructure — the ens-gateway and bridge-relayer packages, and the client stealth stack — is deleted; SIPA (§3.4.4) is the only deposit flow. (The withdrawal feature, also removed with that decommission, has since been **revived on oxide's own relayer** — see §2.4.2.) The sections below describe the retired deposit architecture for reference; the DEPLOYED gateway/relayer instances keep serving legacy-branch builds and their infrastructure is owner-scoped.

#### 2.4.1 CREATE2 stealth deposit + ENS resolution

For maximum L1 privacy: each ENS lookup of `alice.zk.money` resolves to a *fresh* L1 stealth deposit address. Same recipient on L2, unlinkable on L1.

The retired `ens-gateway` implemented ENSIP-10 wildcard + EIP-3668 CCIP-Read on a Sepolia resolver (`ObsidionStealthResolver`):

```
client (viem) → ENS Registry: resolver(namehash("zk.obsidion.test"))
client → Resolver: resolve(dnsEncode("alice.zk..."), callData)
  ↳ revert OffchainLookup(gatewayURL, callData)
client → Gateway: GET /ccip/{sender}/{data}
gateway:
  1. decode → ("alice", inner)
  2. look up alice in UserStore (Postgres)
  3. StealthAddressService.generate(spendingPubKey, l2Address, "alice", viewingKeyNodeXpriv)
     ├── nonce = next sequential for user
     ├── ephemeralKey = derive at path m/.../0'/{nonce}'
     ├── sharedSecret = ECDH(ephemeralPriv, spendingPub)
     ├── stealthTag = sha256ToField(sharedSecret || l2Address)
     ├── recipientHash = sha256ToField(DOMAIN || chain || portal || stealthTag || nonce)
     ├── refundAddr = derive at path m/.../1'/{nonce}'
     └── salt + CREATE2 → depositAddress
  4. sig = sign(resolver || callData || depositAddress || expires) with gateway key
client → Resolver.resolveWithProof(response, extraData)
  ├── recover signer, assert == gateway signer, assert !expired
  └── return abi.encode(depositAddress)
```

`SweepPoller` (background loop in the gateway) polls each persisted stealth deposit address; on funding, POSTs to bridge-relayer `/sweep-stealth`. Relayer calls `StealthDepositFactory.deploy(salt, recipientHash, refundAddr, token, portal)`; the constructor checks the balance and immediately calls the oxide `TEEPortal.deposit(recipientHash, amount)` (via `ITEEPortal`) — a single L1 tx deploys, sweeps, and bridges.

On L2 the relayer claims via `bridge.claim_private_stealth_direct(token, portal, ..., recipientHash, stealthTag, nonce, leafIndex)`. The Noir contract recomputes `stealthTag` from the user's published viewing parameters, asserts it matches, then mints.

**Registration.** Alice POSTs `{username, spendingPublicKey, l2Address, viewingKeyNodeXpriv, signature}` to `/register-tag`. Gateway:

1. ENSIP-normalizes the username.
2. Validates secp256k1 point + HDKey xpriv.
3. Recomputes `messageHash = sha256("OBSIDION_ENS_REGISTER:" || ...)` and verifies the ECDSA signature against `spendingPublicKey`.
4. Persists in `PgUserStore`.

**Gateway is honest-but-curious.** It holds the viewing key node, the spending public key, and the L2 address. It can correlate every stealth address back to the user — but it cannot move funds. If gateway integrity matters more than liveness for a given user, the user can rotate to a different gateway or increment the derivation index manually.

#### 2.4.2 Withdrawals

**Withdraw to L1 is live, finalized by oxide's own relayer** (revived 2026-07-05, superseding the retired bespoke path noted at the end of this section). The user burns their private L2 balance; oxide's relayer — the same vendored process that sweeps SIPA deposits, now run with `--modes deposits,withdrawals` — finalizes the exit on L1 through the Atlatl **Pool**, reimbursed by an on-chain **SubsidyManager** we own and fund. Withdrawals are **zero-tip**: the recipient receives the full amount, and the SubsidyManager reward (a subsidy, NOT a tip deducted from the user amount) covers the processor's gas. Tips stay plumbed as `u128` zeros so a future tipped upgrade is config, not redesign. There is **no new backend server** — the revival is a `--modes` flip on the relayer we already operate plus an on-chain configure/fund step.

**The burn (unchanged).** `TokenService.exitToL1Private` burns the balance on L2 and emits a public per-withdrawal log carrying `{l1Recipient, amount, processorTip=0, proverTip=0, randomness, signature}`. This is the sdk burn path and it did not change in the revival.

**Finalization (headless relayer).** The relayer's withdrawals mode (`OxideTippedWithdrawalProcessor`) discovers published withdrawals, batches them, and submits `Pool.processWithdrawals*`, which calls `TEEPortal.withdraw` per entry — releasing tokens to the recipient and paying the processor `reward = processorTip + subsidy` (= subsidy, since the tip is zero) out of the SubsidyManager. The profit gate (`price(reward) − price(gas) ≥ 0`, hardcoded floor `0n`) only clears once the SubsidyManager is configured with a per-`(portal, withdraw-selector)` reward and funded; the operator does that with `packages/backend/oxide-relayer/scripts/configure-withdrawal-subsidy.mjs` (wei-scale sizing against a worst-case gas ceiling — see its runbook). `Pool.processWithdrawals*` is **permissionless**: any third party can finalize a published withdrawal and claim the reward, so the reserve is sized with headroom for that; the recipient is made whole regardless of who processes.

**Client tracking is on-chain watching, not an HTTP job API** — the relayer is headless (no status endpoint). `WithdrawalTrackingService` (front-core) drives each record by reading chain, through phases `submitting → l2_mined → awaiting_proven → finalizing_l1 → done`. `submitting` is pre-mine and owned by the mobile `useWithdrawFlow` hook; once the burn is mined the hook arms the tracker. Each tick lazily derives the record's **`withdrawalId = sha256(burnTxHash ‖ computeWithdrawMessageHash(portalContext, withdrawal))`** — a byte concat binding `l1Portal`/`l2Portal`/`rollupVersion`/`l1ChainId`; the burn's tx effect can lag mining, so a not-yet-indexed effect is retryable, never a failure — advances on a proven-or-finalized L2 receipt, then polls the authoritative **`TEEPortal.$isWithdrawalSpent(withdrawalId)`** until true, at which point it stamps `done` and best-effort resolves the L1 release tx (matched via the `WithdrawFromAztec` log + Pool calldata) for an explorer link. The L1 contract read lives in an sdk `WithdrawalFinalizationReader` constructed at mobile boot and injected into the front-core tracker, so front-core originates no contract call (node RPC only). The withdrawal record rides the same `RecordStorage`-backed store + `BridgeActivityFeed` projection as SIPA deposits (§3.3).

**Failure vs delay.** A mined burn is irreversibly finalizable, so a stall (relayer down, dry reserve, gas spike, discovery-cursor miss) is not a failure. Terminal `failed` is reachable ONLY from a pre-mine local error (validation / signing / burn throw); every post-mine stall surfaces as a derived, non-terminal **`delayed`** presentation ("taking longer than usual", offering a "Check again" re-poll — never a false-failure notification). This makes the path **trustless in liveness**: because finalization is driven by the public burn log against a permissionless Pool, the withdrawal completes whenever ANY processor runs — ours or a third party's — and the client only observes it.

_Retired bespoke path (pre-revival, for reference): the withdrawal was symmetric to deposits but in reverse, gated by a `_teeSignature` seam on the L1 portal (passed as `"0x"`, so a future TEE attestation could co-sign); the L2 bridge burned and emitted an L2→L1 message, and the L1 portal accepted the message + empty signature and released. The oxide relayer / Pool / SubsidyManager path above replaces it._

### 2.5 Tag resolution (L2 path)

The legacy ens-gateway also ran a flat "tag → L2 address" API. **This branch's wallet no longer calls any of it, the package is deleted from this tree, and the staging deployment has now been decommissioned**: in-app send resolution reads the oxide Registry (§3.3), the onboarding availability probe reads `userByNameHash` the same way, onboarding registration is the blocking a1 `userSignup` (§3.4.3), tag rename is disabled in the app (the Registry has `updateUserNameHash` but the account-service sponsors `userSignup` only — no gasless rename exists), and own-tag recovery is local-only: profile store + the synced Keychain identity map, plus a profile re-enter/verify affordance for the tag-less state (type the remembered tag → Registry-resolve → confirm it maps to the own address → restore persistence). The Registry stores only the one-way nameHash, so reverse address→tag resolution is impossible and a *forgotten* tag string is unrecoverable by design (the on-chain record and funds are unaffected). The table documents the legacy surface for reference:

| Route                                           | Purpose                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------ |
| `POST /register-tag`                            | Bind a tag to an L2 address (same flow as ENS registration above). |
| `GET /lookup/:tag`                              | Availability check.                                                |
| `GET /resolve-l2/:tag`                          | Tag → L2 address.                                                  |
| `PUT /update-tag`                               | Rename.                                                            |
| `GET /resolve-owner/:tag`, `/resolve-xmtp/:tag` | Variants used by XMTP and L1-owner UIs.                            |

This path is *not* private from the gateway operator — it directly maps `@alice` to a stable L2 address.

### 2.6 Trust model summary

| Operator                  | Honest-but-curious learns                                      | If malicious, can                                                     | Cannot                                                                          |
| ------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| oxide resolver + relayer  | SIPA resolution requests, deposit cadence                      | Censor / serve wrong SIPA address → user notices (no funds arrive); delay/censor sweeps | Move funds (`recipientHash` binding; funds are recoverable via the on-device recovery key). |
| paylinkStorage            | Existence of links                                             | Refuse to serve                                                       | Decrypt payload (AES key lives in URL fragment).                                |
| email-registry            | Email ↔ proof events                                           | Censor JWK refresh → email paylinks become unclaimable                | Forge JWTs (Google signs them).                                                 |
| account-service           | Tag-claim requests (nameHash, keyId)                           | Censor / refuse sponsorship → onboarding blocks                       | Claim a different name than the user signed (EIP-712 `NameClaim` binds it).     |
| fees (App-Attest backend) | Device approval requests                                       | Forge approvals up to 20/day on-chain cap                             | Drain FPC beyond contract limits; bypass nullifier replay.                      |
| ObsidionFPC operator      | FPC accounting                                                 | Pause sponsorship, rotate trusted roots/vkeys                         | Forge UltraHonk proofs.                                                         |
| Apple (App Attest root)   | Device attestations                                            | Forge device identity (catastrophic)                                  | Forge Schnorr backend sigs.                                                     |

**Cryptographic invariant.** Every flow has at least one on-chain binding (nullifier, recipient hash, contentHash, or note ownership) that prevents the relevant operator from redirecting funds — even if it is fully adversarial within its API surface.

**XMTP binding is public and permanent.** An account's published XMTP binding (§3.3) emits an on-chain `DataChanged` log filterable by the pinned key, so the `{xmtpAddress ↔ account}` edge is enumerable and its history immutable — the current value is overwritable by an unsponsored self-call, but the historical link is not erasable. This is marginal over the Registry, which already publishes `{tag ↔ account ↔ L2}` publicly; it links the XMTP messaging pseudonym to that already-public graph, trading the retired gateway's operator-gated directory for a public permanent one. Publication is an owned tradeoff — the tag is discoverable by design and the wallet's privacy guarantee is transaction-level, not handle-unlinkability — and the wallet auto-publishes each account's binding in its onboarding batch (§3.4.3), accepting the public edge as the cost of gateway-free discovery. The binding's signature (§3.3) means a reader can never be pointed at an XMTP inbox the account does not control.

**Deployment-identity discipline.** The oxide manifest overlay (§3.2.1) rolls oxide-owned addresses at runtime, while the vendored Noir/Solidity artifacts are pinned to one deployed cut for class-ID / VK parity (§5.5). A deployment that rolls away from the pin would silently desync the two. The wallet surfaces this with a **boot-time `gitSha` drift WARN**: when the active env profile pins an `expectedGitSha` (both the `dev` and `staging` profiles now pin the deploy sha), `OxideEnvRegistryClient` logs a loud, NON-BLOCKING warning if the applied tuple's non-empty `gitSha` differs, telling the operator to re-pin (vendor/oxide + the profile sha) before trusting a smoke. It is observability only — the tuple still applies, and a profile that leaves `expectedGitSha` unset is silent. The fund-protecting counterpart — snapshotting the deposit-derivation inputs at generation and failing closed if the live tuple changes mid-flow — travels with the deposit-path rewire (the deposit path currently fails closed pending its Track 2 replacement; §2.4), so there is no deposit-time identity gate today.

### 2.7 QR / link contact handshake (serverless, Mode 1)

Two users become mutual contacts (and can then pay each other) by one scanning the other's QR. The handshake is **fully serverless and unencrypted by design**: there is no upload, no blob store, and no party that can revoke a code. Alice's app builds a self-contained packet, encodes it inline into the link fragment, and renders the QR offline; Bob's app reads it with no network call.

**Link.** `{name}.zk.money/connect#<base64url-cbor>`. The whole packet rides in the **hash fragment**, so it is never sent to any web server; the route (`/connect`) distinguishes a handshake link from a bare `{tag}.zk.money` user link. The `{name}` host is the sharer's tag and is **load-bearing for a registered (discoverable) user**: the scanner uses it for the registry cross-check (`verifyTag`), and the no-app web fallback resolves `{name}.zk.money/connect` to a stealth deposit address (web page + AASA/universal links are a deferred unit, but the name is carried now so they land without a format change). Only a non-discoverable / forward-compat sharer with no tag omits it (`zk.money/connect#…`); that link carries its receivable target in the packet's `stealthAddress`/`l2Address` instead, and skips the registry guard.

**Packet (codec in `@obsidion/front-core` — `handshakeInlineCodec.ts`).** CBOR with **integer map keys** + raw byte strings, base64url'd. Fields: `version` (`{format}:{chain}`, split into pinned `FORMAT_TO_CBOR`/`CHAIN_TO_CBOR` ints, independent of the `Network` enum order), `kind` (`"handshake"` today; `payment-request`/`privacy` reserved), `xmtpHandle` (20B), `uuid` (UUID v4 string at the TypeScript/API boundary, encoded as 16B on the wire), optional `stealthAddress` (20B), `l2Address` (32B), `time`. Decode is **fail-closed**: bad base64url/CBOR, an unknown format/chain/kind int, an unknown map key, a wrong byte length, a missing required field, or a malformed/zero address all collapse to one opaque reject — the codec is the single enforcement point, so the mobile scan hook and the `xmtp-bot` mirror share the same guarantee. A committed golden vector (`packages/front-core/test/handshake/fixtures/inline-golden-vector.json`) is read by both the front-core codec test and the bot's mirror test to lock the wire format.

**Flow.** (1) Alice mints: build packet → `encodeInline` → render QR, and record the `uuid` locally in `IssuedConnectStorage` (the per-uuid ledger, `{ createdAt }`, pruned after 7 days). (2) Bob scans → `decodeInline` (offline) → if the link carries a `name`, cross-check it against the registry (`verifyTag`) — a discoverable tag whose claimed address contradicts the registry is rejected as a spoof; a name-less link has no such guard (lower-trust, accepted) → add Alice as a `qr-scan` contact when an L2 address is known, or as a non-routable `pending-handshake` row keyed by her XMTP handle when only XMTP is known → fire a connect-back over XMTP carrying the `uuid`. (3) Alice's `ConnectBackReceiver` matches the `uuid` against her ledger, attempts to reverse-resolve Bob for display — **inert since the ens-gateway cutover**: the client always resolves null (the tag↔XMTP mapping lived in the gateway and has no on-chain source; the seam waits for the future Aztec-address→inbox mapping) — so Bob lands as a `pending-handshake` row, and removes the `uuid` (single-use). A later real-L2 add under the same tag/name upgrades the pending row. There is **no blob to revoke**.

**Offline robustness.** A recipient being offline is handled by XMTP store-and-forward to their mailbox. A *failed send* (Bob offline at scan) is persisted to a `PendingConnectBackStorage` outbox and resent on the next connectivity/foreground transition; resends are idempotent (Alice's match → add → remove no-ops a duplicate).

**Trade-off (accepted).** Because the packet is inline, unencrypted, and unrevocable, a Mode-1 link that includes `l2Address` **leaks Alice's L2 address permanently** to anyone who ever sees the QR — the same posture as a public receive address. A link or connect-back that only yields an XMTP handle is stored as `pending-handshake` and must not be used for payment routing until a real L2 address arrives. The connect-back also carries no authenticated Bob identity, so a Mode-1 auto-added contact is unverified and must not carry payment-trust semantics. Privacy-sensitive users are served by a deferred **Mode 2** (interactive one-time claim, financial details revealed only after Alice's consent) — not built yet.

**Transfer receive auto-add (temporary).** Verified XMTP payment receives still keep a development auto-add path: after `TransferReceiver` forward-resolves the sender tag, verifies the transfer event, and confirms `event.from === claims.sender`, the mobile `ContactsByL2.registerL2` adapter best-effort writes `{ name: tag, tag, address: event.from, addressKind: "aztec-l2", verified: true }` into `ContactStorage` so first-time bot/test payments render with a tag instead of a raw L2 address. Duplicate/name conflicts are swallowed by the receiver and the transaction falls back to raw-address attribution. This is not the consented product flow; the QR/link handshake remains the deliberate contact-add path.

---

## 3. Code Architecture

### 3.1 Six-layer model

The CLAUDE.md spells this out canonically; the short rule is:

```
core → contracts → sdk → front-core → wallet-mobile/src
                                       │
                                       └── platform/ (iOS-specific adapters)
backend/* depend on sdk and contracts; not on front-core or wallet-mobile.
```

A new piece of code lands in the deepest layer that fits:

- Pure types/constants with no runtime → **core**.
- Touches `.nr` / artifact codegen / `ContractService` → **contracts**.
- Calls `contract.methods.X()` → **sdk** (note: node RPC alone is *not* sdk).
- Persists state, talks HTTP, transforms data without contract calls → **front-core**.
- Imports `react-native`, `expo*`, JSI bindings, mounts SwiftUI → **wallet-mobile**.

`@obsidion/core` is the lever that lets backend services typecheck without first building Noir artifacts. It has zero workspace deps and pulls `@aztec/*` through `peerDependencies` only.

### 3.2 SDK — direct contract callers

`packages/sdk/src/`:

| Class                                                   | Calls                                                                                                                                                                   |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ObsidionAccount`, `ObsidionAccountContractManager`     | Account state orchestration.                                                                                                                                            |
| `ObsidionAccountEntrypoint` (`obsidion/alpha/account/`) | Builds `TxExecutionRequest`, signs via `authProvider.getSignature()`, drives `entrypoint_contract.methods.execute`. Supports `isSetup`, `cancellable`, intent variants. |
| `ProvenTx`, `proveTxWithProgress`                       | Wraps proving with `proving-progress` event emission.                                                                                                                   |
| `TokenService`                                          | `transfer`, mint, event extraction; L2 bridge side (`exitToL1Private`/withdraw, `deployBridge`).                                                                                                                                     |
| `PaylinkService`                                        | Per-flavor `EmailPaylinkProcessor`, `ZkpNamePaylinkProcessor`, `TwitterPaylinkProcessor`.                                                                               |
| `IdentityRegistryService`                               | zkPassport identity registration.                                                                                                                                       |
| `ClientFeeService`                                      | Quotes + wires `AppAttestFeePaymentMethod` / `ZKAppAttestFeePaymentMethod`.                                                                                             |
| `EmailRegistryService`                                  | Email-proof contract calls.                                                                                                                                             |

`HTTP-only` clients (`PaylinkStorageClient`, `EmailRegistryStoreClient`) currently live in sdk by historical accident — they are documented as pending migration to front-core.

`registryUserResolver` (`readUserByNameHash`) is the forward tag-resolution read primitive: it composes the Registry's `userByNameHash` (nameHash → account address) and `getUser` (account → User struct) into the recipient's on-chain record, returning `null` only for an unregistered name (a zero-address read) and letting any RPC/transport failure throw. front-core's `RegistryTagResolver` (§3.3) wraps it; the resolved `sipaStealthPublicKey` is the recipient's secp256k1 SIPA deposit key (`K1Point` x‖y), NOT the legacy Aztec `masterTaggingPublicKey`.

#### 3.2.1 Oxide env-registry manifest overlay

oxide publishes a hosted **env-registry manifest** (schema v2) per environment (`dev.json`, `staging.json`); the wallet resolves oxide-owned addresses from it at runtime instead of from baked-in constants, so it auto-tracks deployment rolls. The canonical validator is `extractOxideEnvTuple` in the aztec-free leaf `@obsidion/core/oxide`; `OXIDE_ENV_PROFILES` / `resolveOxideEnvProfile` is the single source of truth for which manifest URL + pinned version the runtime fetches (the mobile release guards inspect that same URL — §3.4, §5.5).

Two blocks carry the values:

```jsonc
{
  "schemaVersion": "2",
  "shared":   { "token": "0x…", "certManager": "0x…", "nitroValidator": "0x…", "registry": "0x…", "accountFactory": "0x…", "paymaster": "0x…", "entryPoint": "0x…", "ensDomain": "…", "sipaFactory": "0x…", "depositFeeStore": "0x…", "resolverProofVerifier": "0x…", "resolverGatewayUrl": "…" }, // deployment-wide (dev.json)
  "versions": { "v4": { "current": { "portal": "0x…", "l2Token": "0x…", "enclaveUrl": "…", "pcr0": "…", "pool": "0x…", "subsidyManager": "0x…", "l2SipaBroadcaster": "0x…" }, "history": [] } }
}
```

- **Atomic triple — `enclaveUrl ↔ portal ↔ pcr0`.** Attestation couples the enclave to its on-chain portal binding, so these three are read ONLY from `current` and never mixed across manifest instances; `history[]` entries point at enclaves that die within hours.
- **Shared block.** `dev.json` relocated the deployment-wide `token` (required) / `certManager` / `nitroValidator` (optional) into a top-level `shared` block (sibling of `versions`); they are sourced `shared ?? current`, where the `current` fallback covers `staging.json`'s flat layout. Taking them from `shared` within one fetch is safe — they are not part of the attestation triple. The same block also carries the optional account-abstraction + ENS addresses `registry` / `accountFactory` / `paymaster` / `entryPoint` / `ensDomain` (present on `dev.json`, absent on `staging.json`), sourced the same `shared ?? current` way and consumed by the a1 gasless-onboarding path (§3.4), plus the optional SIPA stealth-deposit surface `sipaFactory` / `depositFeeStore` / `resolverProofVerifier` / `resolverGatewayUrl` (same sourcing), consumed by the wallet's integration of oxide's SIPA deposit pipeline.
- **Deployment-coupled SIPA values.** The optional `pool` / `subsidyManager` / `l2SipaBroadcaster` roll with every redeploy, so — like the attestation triple — they are read from `current` only; a stray `shared` copy is ignored.

Consumers of the canonical parser:

- **`OxideEnvRegistryClient` (`@obsidion/contracts`)** — the runtime read-time overlay. With a profile active and a tuple applied, `ContractService` substitutes manifest `token`/`portal`/`l2Token` over the registry-served values (factory/resolver stay registry-owned); storage keeps the raw registry values and the overlay is derived at read time. Monotonic by tuple timestamp, fail-closed on a malformed/incompatible manifest (serve the cached tuple, else fall back to the raw registry values).
- **`address-registry` `sync-from-oxide`** — a deliberately narrower `{token, portal, l2Token}` extractor that patches the served `deployed-contracts.json`. It keeps its own copy (importing the contracts barrel would drag `@aztec/*` into a `tsx`-run script); a shared fixture (`contracts/test/oxide/fixtures/manifest.json`) is asserted by both suites so the two extractors cannot silently diverge. Transition-compat — scheduled for deletion once every deployed consumer reads the manifest directly.
- **`web-faucet` `api/registry.ts`** — one HTTPS GET that resolves the live L1 `token` for each mint, inheriting the same validation.

### 3.3 front-core — persistence + non-contract logic

`packages/front-core/src/core/`:

- **Storage:** `IStorageAdapter` interface plus `AccountStorage`, `TransactionStorage`, `BalanceStorage`, `TokenStorage`, `TokenPriceStorage`, `ContactStorage`, `SIPADepositStore`, `WithdrawalStorage`, `TxRaceStorage`, `PendingTxStore`. `EncryptedStorageAdapter` wraps any adapter with derived-key encryption. (The legacy `DepositStorage` died with the stealth-deposit decommission; `WithdrawalStorage` is back — rebuilt on the shared `RecordStorage` kernel — with the oxide-relayer withdrawal revival, §2.4.2.)
- **NetworkStorage** is special: it calls `createAztecNodeClient` to validate a node URL via RPC. That is node RPC, not contract interaction, so it stays here.
- **Services:** `BridgeActivityFeed`, `TxLifecycleService`, `WithdrawalTrackingService`, `RegistryTagResolver`, `MasterKeyVault`, `TestAlphaAuthService`, `GlobalEventEmitter`. (The legacy `DepositTrackingService` poller died with its backend; `WithdrawalTrackingService` is back but re-pointed from relayer-HTTP-polling to on-chain watching (§2.4.2), taking an injected sdk `WithdrawalFinalizationReader` so it originates no contract call. SIPA tracking is client-driven in the mobile flow hook.)
- **Forward tag resolution** runs entirely in front-core: `composeWireNameHash` (relocated here from the mobile workspace to keep the resolver layer-legal — it raw-`namehash`es `<bareTag>.<ensDomain>` off the manifest wire domain, never the `zk.money` display brand) builds the node, and `RegistryTagResolver.resolveTag` composes it with the sdk `readUserByNameHash` primitive (§3.2), returning a discriminated `resolved | notFound | staleRollup`. The `rollupVersion` guard (`staleRollup` on mismatch) restores the legacy server-side rollup-scoping 404, a zero-address read is a permanent `notFound`, and a transport failure throws (retryable) — preserving the `ITagForwardResolver` null-is-permanent / throw-is-deferred contract callers depend on. Every recipient-side call site now reads through this resolver — send-to-tag, add-contact, QR-handshake verify, and the XMTP incoming-transfer sender check on mobile all consume it (mobile wires it from the manifest tuple via a shared `resolveTagViaRegistry` helper; onboarding's tag-availability probe reads `readUserByNameHash` the same way) — so the ens-gateway `resolveL2`/`lookupTag` routes are no longer called at runtime (the `TagService` client is deleted along with the gateway package). Tag-initiated XMTP sender/note discovery is restored on a **per-account on-chain binding** in place of the absent gateway `xmtpAddress`: each account may publish a signed envelope (packed `version‖xmtpAddress‖sig`, 86 bytes) into its own `OxideAccount` KV slot (§3.6) under a pinned key (`XMTP_KV_KEY = keccak256("OBSIDION_XMTP_BINDING")`, a precomputed literal in `@obsidion/core/oxide`), where `sig` is the account's deterministic XMTP EOA (§3.2) signing `OBSIDION_XMTP_BINDING:<version>:<chainId>:<account>`. `RegistryTagResolver` reads the recipient's slot after resolving their record (sdk `readXmtpBinding` → `OxideAccount.getData` → recover the signer and accept ONLY if it equals the bound address — defeating a foreign-inbox publish and cross-account / cross-chain replay), surfacing `xmtpAddress` so the intact `TransferBroadcaster` pipeline resumes sending `AztecSendTransfer` DMs; the read degrades to `null` on any absence / verification / transport failure so a resolvable tag never stops resolving. This is the **forward** (sender-discovery) direction only — the receiver still identifies the sender from the in-band `senderTag` verified against the on-chain `TransferEvent` (§2.7), needing no reverse lookup. The binding is auto-published as a trailing `setData` call in the onboarding batch (§3.4.3) — popup-free in the same sponsored op, no separate ceremony — so every account claimed after this shipped resolves forward out of the box. Still pending: a sponsored migration op that back-publishes for accounts claimed *before* this shipped (until one lands, such an account's forward `xmtpAddress` resolves `null` and the broadcast skips), and the **reverse** direction (labeling a claim-less inbound DM by `xmtpAddress → account`).
- **SIPA deposits** ride a dedicated additive store: `SIPADepositStore` (keyed by the counterfactual SIPA address; phases `resolved / funding / funded / broadcast / sweeping / pendingClaim / claimed / failed / recoverable / recovered`, terminal = `{claimed, failed, recovered}` with `endTime` stamping). In the primary third-party flow a record is created at `broadcast` — note discovery is the recipient's first observable signal; `resolved`/`funding`/`funded` occur only when this device is also the sender (`funding` = L1 transfer broadcast with a hash, awaiting receipt — the legacy `l1_pending` equivalent, and the phase that makes the pending card visible the moment the user returns from their wallet). `BridgeActivityFeed` projects it as one of two bridge sources — alongside restored L2→L1 withdrawals (§2.4.2), each an additive store the feed unions at read time (the legacy CREATE2-deposit store is gone; persisted terminal legacy records are simply no longer rendered) — and `groupBridgeHistory` keys SIPA items under the recipient's own identity (`sipa:<recipientL2>`, provenance `sipa-recipient`, labeled by the newest resolved name) rather than a linked-wallet `provider:address` thread.
- **React hooks:** thin wrappers over the storage and services, used identically from any React surface.

### 3.4 Mobile

`packages/mobile/` is a nested pnpm workspace with its own lockfile and a `pnpm.overrides` block that swaps Aztec packages for the JSI forks at install time.

**Forks (`packages/mobile/aztec/`, `packages/mobile/noir/`):**

| Package                 | Forked? | Why                                                      |
| ----------------------- | ------- | -------------------------------------------------------- |
| `@aztec/foundation`     | yes     | Not parameterizable; sync/async mismatch.                |
| `@aztec/bb.js`          | yes     | WASM → JSI Rust → C++ Barretenberg.                      |
| `@aztec/noir-acvm_js`   | yes     | WASM → JSI.                                              |
| `@aztec/noir-noirc_abi` | yes     | WASM → JSI.                                              |
| `@aztec/simulator`      | yes     | Not parameterizable.                                     |
| `@aztec/pxe`            | **no**  | Used upstream; injected with our prover/simulator/store. |

**Overrides (`packages/mobile/package.json`):**

- `@aztec/{foundation,noir-acvm_js,noir-noirc_abi,bb.js}` → workspace forks.
- `@obsidion/front-core` → `front-core-mobile` wrapper.
- `@obsidion/sdk` → `sdk-mobile` wrapper.
- `@obsidion/l1-bridge` → `l1-bridge-mobile` wrapper.
- `@oxide/l1-contracts` → `l1-contracts-mobile` wrapper (the `userSignup` encoders + `OxideAccount` reads for the a1 path, §3.4.3).
- `@obsidion/core`, `@obsidion/contracts`, `@obsidion/proving-progress` are consumed directly (no env-specific code).

**Wrappers** (`packages/mobile/obsidion/*`) re-export the corresponding upstream package after the overrides have re-pointed `@aztec/*` to forks — which is what gives the upstream code mobile-compatible deps without source modification.

**Metro resolution** aliases `@obsidion/core/types` and `@obsidion/core/constants` to source files so Metro does not fall through to compiled `dist/` paths.

**Oxide env selector.** `EXPO_PUBLIC_OXIDE_ENV` (`dev` | `staging`, default `staging`) picks which oxide manifest (§3.2.1) the wallet resolves at runtime, with no source edit; `EXPO_PUBLIC_OXIDE_VERSION` optionally re-pins the stream but is allowlisted to the parity-verified `{v4}` — any other value fails fast at config load (the vendored artifacts match exactly one deployed bytecode lineage). `wallet-mobile/src/config.ts` turns the selection into one `OXIDE_ENV_OVERRIDE` profile (the `dev` profile `OXIDE_DEV_ENV_PROFILE` from `@obsidion/core/constants`, or `undefined` for staging) and feeds that single value to **both** the release guards (via `resolveOxideEnvProfile`'s override arg) and the runtime `ContractService` (set on `contractServiceOptions.oxideEnvProfile` in `app/_layout.tsx`), so the guarded URL and the fetched URL can never diverge. `dev.json` is blocked from a release binary unless the local-smoke escape hatch `EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` is set (§5.4).

#### 3.4.1 On-device PXE bootstrap

`packages/mobile/wallet-mobile/app/_layout.tsx` (RootLayout → PXEInitializer):

```ts
const simulator = new ACVMRNSimulator()                              // JSI Rust
const prover    = new BBRNPrivateKernelProver(simulator)             // JSI Rust → Barretenberg C++
const store     = await createStore("pxe_data", { dataDirectory })   // SQLite (op-sqlite)
await initializePXE({ prover, store, simulator, pendingTxStore, masterKeyProvider })
```

The encrypted `PendingTxStore` and `TxRaceStorage` use `EncryptedStorageAdapter` + `MskDerivedCryptoProvider`, which derives the storage key from the unlocked master secret key. `TxLifecycleService.attach` wires `provingProgress` events into the React UI and resumes any pending transactions and races from the previous session.

In test mode the auth service is `TestAlphaAuthService` + `TestModeAsyncStorageMasterKeyVault` (plain AsyncStorage, ECDSA K256). In production it's `MobileAlphaAuthService` → `SecureKeys.*` JSI bindings → iOS Keychain (Face-ID-gated).

#### 3.4.2 SwiftUI native screens via Expo Modules

UI is SwiftUI hosted by Expo Modules, not React Native components. Each screen is five files:

```
ios/Bridge/Native<Name>Module.swift         // props + events DSL
ios/Bridge/Native<Name>ExpoView.swift       // instantiates VM, hosts UIHostingController
ios/Screens/<Section>/<Name>ViewModel.swift // ObservableObject, colocated with ContentView
ios/Screens/<Section>/<Name>ContentView.swift // SwiftUI view + #Preview blocks
index.ts                                    // requireNativeViewManager + TS interface
```

ViewModels are *never* defined inside ExpoView files — that is what lets `modules/native-ui/PreviewApp/` compile screens for Xcode SwiftUI Previews without pulling in `ExpoModulesCore` (which would crash the preview respawner). A migration helper exists; the convention is enforced socially.

Screens are layered with `StyleSheet.absoluteFill` in tab pages; navigation state lives in React, rendering is in SwiftUI.

#### 3.4.3 a1 gasless onboarding (client)

On first-run onboarding the wallet registers the user's chosen label on oxide's `Registry` as the **authoritative, blocking** step between passkey creation and completion — the ens-gateway `registerTag`/attest/`lookupTag` calls are gone (the availability probe reads `readUserByNameHash` directly, §3.3, and there is no tag-less fallback). It is gasless, sponsored by `account-service` (§3.5). `useOxideAccountRegistration` (`wallet-mobile/src/hooks/`) assembles the collaborators from the resolved `OxideEnvTuple` (§3.2.1) — which requires the a1 shared block, carried by both `staging.json` and `dev.json` — and `runOxideRegistration` (`src/platform/oxide/`) drives two on-chain phases:

1. **Deploy.** Derive the deterministic bootstrap EOA and stealth key from the wallet master secret, mirroring oxide's `account_keys.ts` (`deriveBootstrapKey` / `deriveStealthKey`; the stealth scalar is re-derivable, so it is not persisted). Predict the counterfactual `OxideAccount` from factory + bootstrap key and hand the bootstrap address to `account-service`'s `deploy` route, which CREATE2-deploys the account when absent and is idempotent (a re-run returns `{deployed:false}`). The account's bootstrap secp256k1 key authorizes its own UserOps while it holds no r1 key, so onboarding needs no separate authority-swap step.
2. **Batched claim UserOp.** Compose the wire nameHash `<label>.<ensDomain>` (§3.2) and build one ERC-4337 op whose `executeBatch` carries `userSignup`, — when a device passkey already exists — a second `addAuthKey(r1Key)` self-call installing the stored passkey as the account's first r1 key, and a trailing `setData` self-call publishing the account's signed XMTP binding (§3.3) into its own KV slot under the pinned key, all in the same op (popup-free: the stored key and the offline-derived envelope, no signing ceremony). The whole batch draws from one `callGasLimit`, raised above the `buildUserOp` default to cover the added KV write and kept under the account-service cap so the blocking op can't OOG-revert; the batch is atomic, so the post-verify Registry read below also proves the binding landed. The `resolver` recorded into the signup's `User.resolver` is read live off the `Registry` at claim time (`fetchSignupResolver`: `getResolvers()` → the record matching the live manifest's pool + fee store, the same `selectManifestSipaResolver` selection SIPA discovery uses) — never a pinned constant: resolver owners rotate with oxide deployment rolls, and a stale owner persisted into the on-chain user record makes every subsequent resolve of that tag revert `Registry__ResolverNotFound`, unrepairable under the `userSignup`-only sponsorship allowlist. `account-service` signs the EIP-712 `NameClaim` domain and sponsors the op; the client then adopts ONLY the server's `paymasterAndData` into its locally-built op, independently re-derives the userOpHash via `EntryPoint.getUserOpHash` and aborts on any mismatch (proving the server swapped no field it didn't send), and signs with the bootstrap k1 key — validation runs before execution, so the r1 keys are still empty and the raw k1 signature is accepted. Success is `Registry.readUserAddress(nameHash) == OxideAccount` (and, when an r1 key was sent, `getAuthKeys(OxideAccount)` is non-empty).

The client talks to `account-service` through `AccountServiceClient` (pure viem, five routes) with a per-route App-Attest assertion over a service-namespaced preimage; the device's account-service App-Attest key is registered once via `AccountServiceAttestClient` (`/attest/key`) and persisted. The `userSignup` encoders + `OxideAccount` reads come from `@oxide/l1-contracts` via the `l1-contracts-mobile` wrapper, and a preimage-parity test pins the client's hashes against account-service's so the two viem copies (mobile `viem`, backend `@aztec/viem`) can never drift silently. Because the two L1 phases measure 1–3 min, onboarding awaits them behind a dedicated `registeringTag` progress phase carrying duration-expectation copy (and the HTTP client timeout is sized above the 180s sponsorship window so it can't fire mid-flow); a failure hard-blocks with retry and maps to actionable copy via `resolveOxideRegistrationError` (offline / manifest-unreachable / sponsor-bundler outage / propagation-ambiguous / misconfiguration) rather than surfacing the raw error. An interrupted attempt resumes on the next try — the account re-derives deterministically from the wallet secret and `runOxideRegistration`'s `readUserAddress`/`409` pre-checks skip the already-landed work — and a successful claim persists the label to `UserProfileStorage` + the synced Keychain identity map as own-tag recovery breadcrumbs.

**Legacy-install reset (not a migration).** On first launch per account, `useLegacyInstallReset` (mounted in the tabs layout) reconciles local tag state with the Registry via a three-outcome check (`runLegacyInstallReset`): a registered account whose `nameHash` matches the local tag is kept (a rolled `rollupVersion` / obsolete `l2Address` is logged as registered-but-stale — self-heal awaits sponsored profile mutations); a mismatched record discards the gateway-era local tag from both stores (the keychain clearing write is `usertag: ""` — the map upsert preserves on `undefined`) and lands tag-less for re-enter/verify; an unregistered account claims a fresh tag through the standard a1 flow in the background (the old local tag rides along as the preferred candidate; random retries on taken). Pre-cutover gateway tags are otherwise abandoned by design — they stop resolving on this lineage, and their later re-registration by someone else is legitimate. Terminal outcomes are markered in AsyncStorage so later launches make zero RPC reads; failures retry next launch.

#### 3.4.4 SIPA deposit-note discovery setup

On a dev.json-shaped oxide env, the wallet wires its PXE to discover oxide's resolver-published SIPA deposit notes. The Labs resolver broadcasts a `SIPANote` from its L2 account via the `SIPABroadcaster` Publisher (the manifest `l2SipaBroadcaster`, §3.2.1), and a PXE only decodes notes from registered senders, for contracts whose artifact it holds. `setupSipaDiscovery` (`wallet-mobile/src/platform/oxide/`) therefore does three things: reads the resolver records off the L1 `Registry` and picks the one consistent with the live manifest (`fetchSipaResolverRecords` / `selectManifestSipaResolver` in sdk — matching on `depositPool` + `depositFeeStore`, because resolver records survive deployment rolls and a stale record points at a retired pool), registers that record's `l2Address` as a PXE sender, and registers the Publisher contract (instance from the node, artifact bundled in `@obsidion/contracts`). The setup is idempotent (PXE upserts). The Publisher artifact is codegen'd in-repo from `vendor/oxide`'s `sipa_broadcaster_contract` under the same class-id-parity discipline as the asserted token — compiled with `--inliner-aggressiveness 0` to match oxide's deploy pipeline, with a drift-sentinel test pinning the local-build class id (and, env-gated, the live instance's). The sender-side counterpart is `resolveSipaAddress` in sdk — a CCIP-read (EIP-3668) resolve of `<label>.<ensDomain>` through the Registry's `resolve` → gateway `OffchainLookup` → `resolveWithProof` round-trip, with viem's `ccipRead` driving the HTTP leg, returning the recipient's counterfactual SIPA deposit address (zero-address results are rejected — funding the zero address is unrecoverable; resolved addresses are single-use and resolved fresh per deposit, never cached). The Registry's CREATE2 predictor `predictSIPA` is exported alongside it for offline-derivation parity checks. The claim path that consumes discovered notes is the Track 2 deposit replacement (§2.4).

The recipient-side offline stealth crypto lives in front-core (`core/services/deposits/sipa/`, pure compute — no contract call, no RPC): pure-JS mirrors of oxide's resolver-lib on `@noble/curves` (the upstream rides native libsecp256k1 bindings, which don't load in React Native). It covers the bilinear ECDH `deriveSharedSecret` (needed only for no-note recovery — a discovered note's `message_secret` IS the shared secret), `computeStealthRecipientHash` (`sha256ToField(DOMAIN_MAGIC ‖ secret ‖ l2Address)`), the recovery key pair (`deriveRecoveryAddress` = `userPub + secret·G`, `deriveRecoveryPrivateKey` = `userPriv + secret mod n` — a single scalar add for a discovered note, no search), the EIP-191 `recoverERC20`/`recoverETH` digest + signing helpers, and the offline CREATE2 mirror `computeSIPAAddress`. Each SIPA is an ERC-1167 clone of the Registry's `sipaImplementation` (an immutable) with the five per-deposit values embedded as immutable args, so the address is `CREATE2(Registry, salt 0, keccak256(cloneInitCode(sipaImplementation, args)))` — deployer = the Registry, since `SIPAFactory` is a delegatecalled library; the recipient reads `Registry.sipaImplementation()` once (memoized) to reconstruct the OZ clone init code offline. Deriving the SIPA address from a discovered note is primary-path load-bearing: it locates the L1 `Sweep(index, netAmount)` log that supplies the lazy-claim inputs. It is pinned in tests to an independent viem reconstruction of the clone init code and — env-gated — to a locally-deployed Registry's `predictSIPA` on anvil and the deployed `Registry.predictSIPA` on Sepolia.

The claim path composes those pieces in `syncSipaDeposits` (`wallet-mobile/src/platform/oxide/`): page the discovered `message_secret`s off the Publisher (`fetchSipaNoteSecrets`, sdk), derive each note's SIPA address offline, read the SIPA's L1 `Sweep` events (`readSweepEvents`, sdk — the only source of the claim's inbox index + net amount), extract the deposit's L1→L2 message key from the sweep transaction's portal `Deposit` event (`readDepositMessageKey` matches on the leaf index — one relayer batch can carry several sweeps), wait for settlement (`isL1ToL2MessageReady`; the claim asserts the settled root, so claiming earlier just fails), then `TokenService.claimSweptDeposit` runs the utility `store_unclaimed_deposit` simulation in the recipient's PXE — no tx, no gas, no proving; `balance_of` reflects the net amount and the next transfer/withdraw consumes the deposit on-chain (the contract sources its own portal binding and dedups by inbox index). Known SIPAs keep being scanned on every sync: a re-used/topped-up SIPA is re-swept but never re-broadcast, so later `Sweep` events surface only here, each claiming independently (`claimedInboxIndexes` on the record). A funded SIPA at or below the fee floor can never be swept and flips to `recoverable`; a sweepable-but-unswept one shows `sweeping` (the permissionless self-sweep fallback is built by `buildSipaSweepCall` — deploy+sweep atomically via Multicall3 `aggregate3`, or sweep-only when the SIPA is already deployed; its submission channel is the deposit UX's external-wallet path). Per-note failures are isolated and retried on the next sync.

SIPA is the **only** deposit flow: `useSIPADepositFlow` (which mirrors the retired legacy hook's prop contract) owns the four native screens (connect / detail / history / manual) unconditionally — the `sipaDepositEnabled` env gate is gone with the cutover, the legacy `useDepositFlow` and the whole CREATE2 stealth client stack are deleted. Capability parity with the legacy flow: the wallet picker + WalletConnect sends (through the record-free `sendL1Transaction`/`sendErc20Transfer` channel), the Coinbase EIP-681 deeplink path, the manual screen's QR/copy/share/refresh (refresh re-resolves a fresh single-use address; a `validityNote` frames the resolver's ~1-day retention), progress in the wallet-mode thread (SIPA records render beside legacy rows in `buildChatMessages`, matched by sender wallet; self-initiated records carry the sender-wallet identity; tapping a row opens the same tx-detail tracking sheet, the SIPA phases projected onto the legacy five-step ladder), Activity-tab, home recent-list, and home Pending-tab rows (Activity derives from its existing `ActivityFeed` subscription — the union already carries the SIPA store; the home surfaces map the flow hook's records through the same row transform, in-flight-only for the Pending tab — all rendered with the legacy deposit rows' shape/copy and tapping through to the same tracking sheet), auto-advance from address screen to progress on funding, balance refresh on completion, and completion notifications (claimed/recovered/failed collapse onto the bridge producer's done/failed vocabulary, keyed per inbox index so a re-used SIPA notifies per deposit). Two legacy capabilities are re-based rather than reproduced: funding detection is client-side (a balance poll while the flow is open, plus the WC receipt) instead of ens-gateway push — for third-party deposits the recipient's first observable signal is the broadcast note by design — and the gateway's TTL/expiry model becomes the resolver retention window. New over the legacy flow: the fee-floor pre-check blocks sub-fee sends before signing (`amount > depositFee` — the pool hard-reverts at or below it, and a third-party sender has no client guard), and `recoverable` records surface the `recoverERC20` exit (`runSipaRecovery`: recovery key derived on-device from the stealth scalar + note secret, fail-closed on an address mismatch, EIP-191 signature, submitted through the connected wallet to the user's own L1 address, record flips `recovered` on confirmation).

### 3.5 Backend services

| Service            | Port | Stack                      | Owns                                                                                                                                |
| ------------------ | ---- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `address-registry` | 8082 | Express                    | Serves `deployed-contracts.json` (read-only).                                                                                       |
| `paylinkStorage`   | 5020 | Express + Zod              | Ephemeral in-memory paylink payload storage.                                                                                        |
| `email-registry`   | 5010 | Express                    | Google JWK rotation (4h cron), Mailgun webhook, prices cache, admin account + sponsorFPC for JWK sync txs.                          |
| `fees`             | 5040 | Express + @aztec/pxe + sdk | FPC deployment, fee-juice bridge, App-Attest approval issuance.                                                                     |
| `account-service`  | 5060 | Express + Postgres         | L1 ERC-4337 onboarding operator: claims a user's oxide `Registry` name, optionally sponsoring the gas. Forked from oxide's test-only `@oxide/account-service`. `ENABLED_SERVICES`-gated sub-services: the EIP-712 `NameClaim` domain-signer, the op-allowlisted `OxidePaymaster` sponsor (accepts a `userSignup` optionally followed IN ORDER by a single `addAuthKey` self-call that installs the first r1 key and a single `setData` self-call that writes ONLY the pinned XMTP-binding key with a zero value and a length-capped payload — the four sanctioned batch shapes `[userSignup]`, `[userSignup, addAuthKey]`, `[userSignup, setData]`, `[userSignup, addAuthKey, setData]`; the pinned-key + length bound keeps the narrowly-reopened sponsored storage write from smuggling anything else; durable one-shot `sponsorship_claims` ledger + per-`keyId` signup quota), and the single-EOA `handleOps` bundler + idempotent `deploy` (CREATE2 `OxideAccount`, advisory-locked per predicted account; the account's bootstrap k1 key authorizes its UserOps until an r1 key is installed, so there is no separate upgrade transaction). Every mutating endpoint is App-Attest gated (atomic CAS counter; production Apple cert-chain/OID + P-256 verifier, enforced outside `IS_TEST_MODE`), operator keys supplied as raw SSM secrets in staging (reusing the keys already wired into the deployed contracts) and KMS-backed in prod (§4.7), no account recovery (single-passkey credential). The bundler EOA must be allowlisted on the production `OxidePaymaster` (`$allowedBundler`, via the constructor or `setBundlerAllowed`) or every sponsored op reverts at validation, and the paymaster's on-chain `signer` must equal the operator's sponsor key or every sponsorship signature is rejected — both are preflighted at startup alongside the EIP-7951 P-256 precompile, all failing closed (the local-anvil harness proves the gasless flow against that precompile via `anvil --odyssey`). Deployed to the staging ECS/Fargate tier (`iac/envs/staging`, reachable at `account.staging.zk.money`, built + rolled by `deploy-backend-staging.yml`) as a **singleton** — the bundler serializes its shared L1 EOA nonce in-process only, so it pins `desired_count=1` (min==max==1) and a deploy's brief two-task overlap is rolled in a low-traffic window or behind `FREEZE` — with its three operator roles (domainOwner, paymaster-signer, bundler EOA) each supplied as a raw secp256k1 private key via SSM (`ALLOW_RAW_KEYS=true`, reusing the existing staging keys so the on-chain signer/authorization/allowlist state already matches; KMS/BYOK is the prod-hardening path, esp. for the non-rotatable domainOwner), a per-service Postgres DB, and a mandatory CloudFront origin that forwards the `x-app-attest-assertion` header so the gate (functional — the verifier is implemented, so no auth bypass ships) actually receives it; at boot the service loads its `OXIDE_ACCOUNT_*` config + `DATABASE_URL` from the tier's SSM bundle. |

The address-registry pattern decouples deploys from code: services read contract addresses at startup from `ADDRESS_REGISTRY_URL`, not from hard-coded constants.

**SIPA deposits-mode relayer (oxide upstream, ops).** The SIPA deposit path's sweeper is oxide's own `@oxide/oxide-relayer`, run from source at the `vendor/oxide` pin — configuration only, no fork. It lives at `packages/backend/oxide-relayer/` next to the other services (`pnpm start` / `pnpm start:dry`), but is deliberately NOT a pnpm workspace member: `run.sh` builds a self-contained copy of the vendored yarn workspace under its gitignored `runtime/` and runs it `--modes deposits`. The copy is load-bearing — the wallet's pnpm install plants node_modules inside the vendored packages, so a build sharing that tree mixes two `@aztec/foundation` realms and cross-package `instanceof` checks fail at runtime; one module realm per process. The run targets the operative staging manifest by default (`ENV_REGISTRY_URL` overridable — dev.json is a different deployment), is scoped to the Labs resolver (`--resolver-scope allowlist`; the allowlisted operator EOA is a per-deployment value that must be refreshed from the live registry's `getResolvers()` alongside the vendor pin, or discovery scopes to a ghost and sweeps nothing), discovery is broadcaster-log-gated (`KnownSIPA`s come only from `broadcast_sipa` logs of in-scope resolvers, read via `node_getPrivateLogsByTags`), `--subsidy-manager` is re-read from the live manifest at every start (it rolls with each deployment; a stale value points at a retired contract), and `--allow-unprofitable true` keeps the dev economics floor off. `--disable-submission true` gives a signerless boot/idle check; real sweeps need the relayer EOA funded with Sepolia ETH.

### 3.6 L1 contracts

`packages/l1-bridge/contracts/` (Solidity, Forge):

- `EnrollmentPortal.sol` — stores App Attest pubkeys. The only obsidion-owned L1 contract left: the CREATE2 stealth set (`StealthDepositFactory.sol`, `StealthDeposit.sol`, `ObsidionStealthResolver.sol`) was deleted with the stealth-deposit decommission (the deployed Sepolia instances keep serving legacy-branch builds).

The account contract is oxide's vendored **`OxideAccount`** (ERC-4337, in `vendor/oxide/l1-contracts`), which beyond the auth-key + signup surface exposes a per-account arbitrary KV store — `setData(bytes32,bytes)` / `getData(bytes32)` (writable only through the account's own EntryPoint-validated execution or an unsponsored self-call, with a key-indexed `DataChanged` event) — that the wallet uses for the XMTP binding (§3.3). The L1↔L2 deposit portal itself is the **vendored oxide `TEEPortal`** (in `vendor/oxide/l1-contracts`), which builds the Aztec L1→L2 message with a `recipientHash`-bound `contentHash`. obsidion compiles the vendored sources into its own Forge build; the remappings mirror oxide's layout after its `src/{core,periphery,generated}/` split — `@core/`, `@periphery/`, `@generated/` point at the matching `vendor/oxide/l1-contracts/src/` subdirs (the compile gate `TEEPortalCompileGate.t.sol` exercises `@core/TEEPortal.sol` + `@periphery/Pool.sol`).

The package's TS side keeps the shared derivation/hash utilities (`derivation.ts`, `hash.ts` — consumed by the SIPA crypto and the SDK), the `TEEPortalAbi` mirror with its oxide ABI-parity tests, and the local/test-harness deploy helpers (`deployBridgeContracts*` — MockERC20 + TEEPortal + Pool on anvil; there is no production L1 deploy surface anymore). Sandbox addresses surface in `deployed-contracts.json` under `l1Addresses`.

### 3.7 Cross-package data flow examples

**Send tokens** — SwiftUI Confirm Send → RN bridge → `usePaymentFlow` hook in `wallet-mobile/src` → `TokenService.sendToken` (sdk) → `ObsidionAccountEntrypoint.createTxExecutionRequest` (sdk) → `authProvider.getSignature` (front-core + mobile platform adapter) → `proveTxWithProgress` (sdk) emits via `provingProgress` → `node.sendTx` → `PendingTxStore` (front-core) → `TxLifecycleService` (front-core) polls → `TransactionStorage` updates → `globalEventEmitter` → Activity tab re-renders.

**Create paylink** — Create-Paylink SwiftUI → `useCreatePaylink` → `PaylinkService.createPaylink` (sdk) builds + deploys escrow contract → `paylinkEmail.methods.constructor` → `PaylinkStorageClient.put` (sdk for now) → returns URL.

**L1 stealth deposit** _(REMOVED — the CREATE2 stealth client stack was deleted with the ens-gateway decommission; SIPA is the only deposit flow. The retired chain, for reference: "Add Funds" → ens-gateway `POST /deposit-address` → user sends ERC-20 → gateway `SweepPoller` → bridge-relayer `POST /sweep-stealth` → `StealthDepositFactory.deploy` → `TEEPortal.deposit` → L1→L2 message → `bridge.claim_private_stealth_direct` → client trackers. The deployed gateway/relayer keep serving legacy-branch builds.)_

---

## 4. Testing and CI

### 4.1 Frameworks

- **TypeScript/JavaScript:** Vitest across every package. Coverage available via `--coverage` (`@vitest/coverage-v8`); no enforced global threshold today beyond the user-global rule.
- **Solidity:** Foundry / `forge test` in `packages/l1-bridge`.
- **Mobile E2E:** Maestro YAML flows (`packages/mobile/wallet-mobile/maestro/`) for iOS simulator; black-box, no source access needed. Not yet wired into CI.
- **PreviewApp:** SwiftUI `#Preview` blocks executed via Xcode (optionally driven from Claude Code via `xcrun mcpbridge`).

### 4.2 Test layout

| Package                | Tests live in                                                                                                                | Notes                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `core`                 | —                                                                                                                            | Library has no runtime; checked transitively + via core-isolation guard.           |
| `contracts`            | unit tests for `ContractService`                                                                                             | Requires `@obsidion/core` built.                                                   |
| `sdk`                  | `packages/sdk/test/{alpha_account,paylink,token,email,identity,obsidion-wallet,pending,testnet,token,utils,xmtp,zkPassport}` | Sandbox + Postgres required.                                                       |
| `front-core`           | per-class unit tests                                                                                                         | Builds sdk first transitively.                                                     |
| `l1-bridge`            | `bridge.test.ts`, `integration.test.ts`, `stealth.test.ts` (Vitest) + `*.t.sol` (Forge)                                      | Mixed TS + Solidity.                                                               |
| `backend/*`            | per-service `vitest.config.ts`                                                                                               | `paylinkStorage`, `fees`, `email-registry`.       |
| `proving-progress`     | minimal unit tests                                                                                                           | EventEmitter only.                                                                 |
| `mobile/wallet-mobile` | Vitest unit + Maestro YAML                                                                                                   | E2E flows: `onboarding.yaml`, `faucet.yaml`, `send-token.yaml`, `browse-all.yaml`. |

The SDK tests are the heaviest suite: each subdir requires a sandbox on `localhost:8080` and Postgres on the standard port. CI brings these up sequentially in `ci-sandbox.yml`.

### 4.3 GitHub Actions (`.github/workflows/`)

| Workflow                     | Triggers                                       | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ci-core.yml`                | push, PR                                       | Runs `scripts/verify-core-isolation.mjs` — walks compiled `dist/` and fails if `@obsidion/core` resolves into SDK/contracts/l1-bridge code. This is the structural guard on the layering rule.                                                                                                                                                                                                                                                   |
| `ci-bridge.yml`              | push, PR                                       | `forge test -vvv` plus Vitest in `l1-bridge`. Caches `out/` and `cache/`.                                                                                                                                                                                                                                                                                                                                                                        |
| `ci-app-attest-vk-drift.yml` | PR on app-attest-circuit / VK / artifact paths | Regenerates the circuit + VK and runs `git diff --exit-code` on `packages/core/src/constants/index.ts` and `packages/contracts/src/artifacts/target/app_attest_chain/app_attest_chain.json`. Catches the "fresh VK against stale bytecode" class of silent on-chain reverts in the FPC's recursive verifier. 30-min timeout because `Barretenberg.new({}).getVerificationKey` has wedged before.                                                 |
| `ci-bb-rn.yml`               | bb-rn.js / foundation paths                    | macos-15. Asserts all 8 crypto fixture categories committed and version-coherent with `@aztec/bb.js`; resolves `BARRETENBERG_VERSION` from `Nargo.toml`; builds bb-rn.js TS + Rust slice for sim-arm64; boots iPhone simulator dynamically; runs `bbrntester.app`; scrapes `[BBRN_TESTER]` markers via os_log + console-pty; waits up to 25min for `ALL_TESTS_DONE`. This is the **cross-impl crypto parity gate** between TS/WASM and iOS Rust. |
| `ci-backend.yml`             | push, PR                                       | Matrix; currently `paylinkStorage` only (others commented).                                                                                                                                                                                                                                                                                                                                                                                      |
| `ci-postgres.yml`            | push, PR                                       | Two jobs: `email-registry` (vitest) and `account-service` (typecheck + store/unit vitest on a throwaway Docker Postgres, then the local-anvil e2e). The e2e starts `anvil --odyssey` for the EIP-7951 P-256 precompile at 0x100 and asserts the precompile is live before running — foundry is pinned (`foundry-toolchain` `version`) to a release that still ships `--odyssey` (later foundry removed it, which silently skipped the e2e green).                                                                                       |
| `ci-sandbox.yml`             | push, PR                                       | `build-contracts` compiles Noir once, caches its own build for skip, and uploads `target/` as a run-scoped artifact; the four consumers each `needs: build-contracts` and fan out in parallel, downloading that artifact — `build-contracts` → {`contracts-unit`, `sdk-tests` (sandbox + Postgres; sub-tests: alpha_account, email registries, identity, token, paylink variants), `fees`, `front-core`}.                       |
| `ci-mobile.yml`              | push, PR                                       | Builds `@obsidion/core`, runs Vitest in `wallet-mobile`.                                                                                                                                                                                                                                                                                                                                                                                         |

### 4.4 Cross-impl parity

The only parity gate currently shipping is `ci-bb-rn.yml`, which checks that crypto primitives produce identical bytes across:

1. `@aztec/bb.js` (WASM, TS),
2. native Rust on bb-rn.js,
3. the iPhone simulator (linked against the same Rust slice + Barretenberg C++).

Fixtures live in `packages/mobile/bb-rn-tester/fixtures/`, are version-stamped with `@aztec/bb.js`, and the workflow refuses to run if the stamp drifts from the consumer's package.json.

### 4.5 Quality gates summary

- Type checks at every `pnpm build` (`tsc -b` / `tsc --noEmit`).
- Core isolation gate (`ci-core.yml`).
- App-Attest VK drift gate (`ci-app-attest-vk-drift.yml`).
- bb-rn crypto parity gate (`ci-bb-rn.yml`).
- Sandbox integration runs (`ci-sandbox.yml`).
- Solidity test gate (`ci-bridge.yml`).
- No enforced coverage threshold in CI today.

---

## 5. IaC and Release Management

### 5.1 Backend infrastructure (Terraform)

Backend deployment is codified as Terraform under `iac/`. The **staging tier** (`iac/envs/staging`, eu-west-2, `*.staging.zk.money`) is production-shape on testnet: an ECS/Fargate cluster behind an ALB, a per-service CloudFront distribution in front of each public service (the ALB security group only accepts CloudFront-origin ingress — a direct ALB hit is refused), a CloudFront-scoped WAF, a shared RDS Postgres (per-service DB + LOGIN role, bootstrapped from a bastion via `iac/scripts/rds-bootstrap.sh`), per-service SSM SecureString bundles loaded into `process.env` at boot (`packages/backend/src/secrets`; account-service's operator keys ride in its bundle as raw secrets), and a shared per-tier ECR repo. Each service is built into a `<service>-<sha>` image from `iac/backend-compose/Dockerfile.service` and rolled by `.github/workflows/deploy-backend-staging.yml` (GitHub OIDC, no static creds; ECR is immutable). Live services: `fees`, `email-registry` (+ a JWK-cron worker), `paylink` (DynamoDB + two Lambdas + API Gateway), `address-registry` (S3 + CloudFront), and `account-service` (§3.5). `ens-gateway` and `bridge-relayer` have been decommissioned (packages and staging deployment both removed). Full bring-up + operational steps live in `iac/docs/staging-deploy-runbook.md`. **Mobile** release, by contrast, has no automation — no `eas.json`, no Fastlane, no documented TestFlight pipeline; the iOS build/upload stays manual (§5.4).

### 5.2 Contract deployment

`packages/backend/scripts/deploy.ts` is the unified deployer. Driven by `pnpm run:deploy:testnet` (and sandbox/mainnet equivalents).

Capabilities:

- `--includes` / `--excludes` — pick specific contracts (sponsorFPC, obsidionFPC, emailRegistry, paylink*, obsidionTokenBridge, obsidionAccountAlpha, USDC, EURC, …).
- `--tokens` — deploy a specific token list.
- `--force` — redeploy even if a current address exists.
- `--registryPath` — override the registry JSON location.
- `--recompilePaylinks` — offline recompile only, no on-chain txs.

Env: `ADMIN_SECRET_KEY`, `GOOGLE_CLIENT_ID`, `BACKEND_URL`, `L1_RPC_URL_TESTNET`.

### 5.3 The address-registry pattern

`packages/backend/address-registry/deployed-contracts.json` is the single source of truth for contract addresses. Schema (per version key, e.g. `"0.1.0"`):

```jsonc
{
  "0.1.0": {
    "adminAccount":     { "address": { "testnet": "0x…", "sandbox": "0x…" }, "artifactHash": "0x…" },
    "sponsorFPC":       { … },
    "obsidionFPC":      { … },
    "emailRegistry":    { … },
    "obsidionTokenBridge": { … },
    "USDC":             { … },
    "l1Addresses":      { "testnet": { "factory": "0x…", "portal": "0x…", "token": "0x…" } }
  }
}
```

`artifactHash` is a determinism check — the compiled artifact has to hash to the same value the registry recorded, or the deployer refuses. Backend services read from `address-registry:8082` on boot and resolve contracts by network + name.

### 5.4 Mobile release

- **Expo app config:** `packages/mobile/wallet-mobile/app.json`. Bundle ID `xyz.obsidion.mobile`. No `eas.json` present.
- **CRS files:** `bn254.local` and `grumpkin.local` (~71MB) are downloaded via `pnpm build:crs` (which calls `scripts/download-crs.sh`, itself driven by a Rust binary). They must be added to the Xcode project under Build Phases → Copy Bundle Resources for the app to find them at runtime.
- **Build outputs:** native Rust slices and the JSI modules produce XCFrameworks consumed via CocoaPods.
- **Release defenses:** the app crashes loudly at config load (`wallet-mobile/src/config.ts`) when `IS_TEST_ACCOUNT=true` in a release configuration; likewise it refuses a release build whose selected oxide manifest resolves to `dev.json` (the repurposable dev manifest must never ship) unless the local-smoke escape hatch `EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` is set, and asserts every non-enclave outbound URL is HTTPS. The manifest is chosen by `EXPO_PUBLIC_OXIDE_ENV` (§3.4, `staging` default); both `EXPO_PUBLIC_OXIDE_ENV=dev` and the escape hatch are bundle-time-inlined env vars that must NEVER be set in an EAS/release profile.

### 5.5 Version pinning and bumps

The Aztec SDK version is the centralized pinned value: every package references it, and `Nargo.toml` for every Noir contract pins the same tag.

`pnpm bump` (in root `package.json`):

```
pnpm update-versions && pnpm install && pnpm build-contracts
```

- `pnpm update-versions` runs `scripts/update_versions.sh --oldVersion vX --newVersion vY`, which sed-rewrites:
  - every `Nargo.toml` `tag = 'aztec-packages-vX'` → vY,
  - every `package.json` `"@aztec/*": "X"` → vY,
  - skipping `packages/mobile/*` (mobile is bumped separately because of the forks).
- `pnpm install` re-locks.
- `pnpm build-contracts` recompiles all Noir + regenerates artifacts + re-runs codegen so TS bindings match.

`AZTEC_VERSION` is also pinned as an env var in each CI workflow that needs the Aztec CLI installed (`ci-sandbox.yml`, `ci-postgres.yml`, `ci-app-attest-vk-drift.yml`, `ci-bb-rn.yml`).

**`vendor/oxide` pin.** The oxide submodule (`vendor/oxide`, remote `aztec-labs-eng/oxide`) is pinned to an explicit commit, not a moving branch: the vendored Noir/Solidity contract sources must match the **deployed** bytecode for class-ID / verification-key parity, so the pin tracks the **deploy lineage** (`arv/deployments`) rather than `main` (which carries contract-changing work a given deployment lacks — pinning there breaks parity). The exact commit lives in the gitlink and is the source of truth; because the live deployment is a moving pointer, the pin is re-verified and re-bumped per deployment roll. Bumping is order-sensitive: checkout the new commit, recursively update nested submodules, **stage the `vendor/oxide` gitlink before any `pnpm install`** (else the root `prepare` hook's `git submodule update` reverts it), then for any consumed contract that changed, rebuild the artifact (`pnpm build-contracts -c <contract>`) and reconcile `packages/l1-bridge` against the vendored `l1-contracts` (`forge build --root vendor/oxide/l1-contracts` to refresh `out/` first if a periphery artifact moved). Both the `dev` and `staging` env profiles' `expectedGitSha` (`OXIDE_DEV_ENV_PROFILE` and the `Network.TESTNET` entry of `OXIDE_ENV_PROFILES`, in `@obsidion/core/constants`) — the full 40-char deploy sha of the pinned cut — are re-pinned in the **same** roll; a boot-time WARN fires when the live tuple's `gitSha` drifts from either (§2.6), so a stale pin surfaces as a loud (non-blocking) signal rather than a silent overlay/pin desync.

### 5.6 Local end-to-end

`packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh` brings up all six backends pointed at testnet for in-emulator development. The sandbox path is `aztec start --local-network`; readiness is verified with a `node_getNodeInfo` JSON-RPC call to `localhost:8080`.

`scripts/nuke-and-rebuild.sh` is the documented escape hatch when the build chain (core → contracts → l1-bridge → sdk → backend) drifts out of sync.

---

## Appendix — Glossary

- **PXE** — Aztec's Private Execution Environment. Runs on-device on mobile.
- **CRS** — Cryptographic Reference String. BN254 + Grumpkin trusted-setup bundles required for Barretenberg.
- **JSI** — React Native's JavaScript Interface; native code reachable without serialization.
- **CCIP-Read (EIP-3668)** — Off-chain lookup via a contract-revert protocol; used here for ENS stealth-address resolution.
- **ENSIP-10** — Wildcard ENS resolution.
- **FPC** — Fee Payment Contract (Aztec native concept).
- **`tpk_m`, `tsk_m`** — Master tagging public/secret key; tagging is used for note discovery and is the least sensitive of the four derived keys.
- **`ovsk_m`** — Master outgoing-viewing secret key; reveals sent notes if leaked.
- **App Attest** — Apple's device-identity attestation (P-256, Secure Enclave-bound).
- **Authwit** — Aztec authorization-witness; here, the per-tx authorization consumed by `entrypoint_with_intent`.
