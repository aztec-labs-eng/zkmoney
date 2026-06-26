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
2. **Deposit from L1** by sending tokens to a stealth address derived from an ENS name; the bridge-relayer sweeps and claims on L2 automatically. The user needs neither L1 gas nor L1 secrets.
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
| `@obsidion/sdk`                  | Direct contract callers: `ObsidionAccountEntrypoint`, `TokenService`, `PaylinkService`, `TokenBridgeService`, `IdentityRegistryService`, `ClientFeeService`. |
| `@obsidion/front-core`           | Storage adapters, HTTP service clients, in-memory aggregators, React hooks. No contract calls of its own.                                                    |
| `@obsidion/proving-progress`     | Standalone `EventEmitter` consumed by SDK + mobile UI to drive proving-stage UI.                                                                             |
| `packages/l1-bridge`             | Solidity contracts (`StealthDepositFactory`, `StealthDeposit`, `ObsidionTokenPortal`, `EnrollmentPortal`, `ObsidionStealthResolver`) + TS utils.             |
| `packages/backend/*`             | Six Express services (address-registry, paylinkStorage, email-registry, fees, ens-gateway, bridge-relayer).                                                  |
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
3. `certChainVkeyHash == config.trusted_vkey` (single trusted pair, equality check — no list scan).
4. `rootCaHash == config.trusted_root`.
5. Recursive UltraHonk proof of the cert chain (500 Fields).
6. Grumpkin pubkey is on-curve.
7. Date freshness: `date == pack_date(anchor_date)` and within 1 hour.
8. Schnorr signature over `Poseidon2WithSeparator([date, tx_index, tpkMHash], selector)` with the user's Grumpkin pubkey.
9. Emit the same nullifier shape for replay protection.

**Consolidated config (one read).** `max_fee`, the trusted cert-chain vkey hash, and the trusted root-CA hash are packed into a single `config: DelayedPublicMutable<Config, 3600>` (`Config { max_fee: u128, trusted_vkey: Field, trusted_root: Field }`), read once per execution via `config.get_current_value()`. A private `DelayedPublicMutable` read costs one historical public-storage proof (a `WithHash` inclusion proof + a packed-value hint) regardless of `T`'s packed length, so packing the three values collapses the entrypoint's storage reads from three to one — 6 node round-trips → 2. Trust is a single `(trusted_vkey, trusted_root)` pair checked by equality (no array membership scan); the admin setters (`set_max_fee` / `set_trusted_vkey` / `set_trusted_root`) read-modify-write the whole *scheduled* config so two updates within the 3600s delay window merge rather than clobber. A vkey/root rotation is a hard cutover (no old+new overlap). The 9-arg private ABI of `fee_entrypoint_sponsor_zk` is unchanged; the storage-layout change requires an FPC redeploy (new class id/address).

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

CEX-style deposits: the user transfers tokens to an L1 address; everything else is automated by the bridge-relayer. There is one live deposit flow — CREATE2 stealth — described below.

#### 2.4.1 CREATE2 stealth deposit + ENS resolution

For maximum L1 privacy: each ENS lookup of `alice.zk.money` resolves to a *fresh* L1 stealth deposit address. Same recipient on L2, unlinkable on L1.

`ens-gateway` implements ENSIP-10 wildcard + EIP-3668 CCIP-Read on a Sepolia resolver (`ObsidionStealthResolver`):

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

`SweepPoller` (background loop in the gateway) polls each persisted stealth deposit address; on funding, POSTs to bridge-relayer `/sweep-stealth`. Relayer calls `StealthDepositFactory.deploy(salt, recipientHash, refundAddr, token, portal)`; the constructor checks the balance and immediately calls `portal.depositToAztec` — a single L1 tx deploys, sweeps, and bridges.

On L2 the relayer claims via `bridge.claim_private_stealth_direct(token, portal, ..., recipientHash, stealthTag, nonce, leafIndex)`. The Noir contract recomputes `stealthTag` from the user's published viewing parameters, asserts it matches, then mints.

**Registration.** Alice POSTs `{username, spendingPublicKey, l2Address, viewingKeyNodeXpriv, signature}` to `/register-tag`. Gateway:

1. ENSIP-normalizes the username.
2. Validates secp256k1 point + HDKey xpriv.
3. Recomputes `messageHash = sha256("OBSIDION_ENS_REGISTER:" || ...)` and verifies the ECDSA signature against `spendingPublicKey`.
4. Persists in `PgUserStore`.

**Gateway is honest-but-curious.** It holds the viewing key node, the spending public key, and the L2 address. It can correlate every stealth address back to the user — but it cannot move funds. If gateway integrity matters more than liveness for a given user, the user can rotate to a different gateway or increment the derivation index manually.

#### 2.4.2 Withdrawals

Symmetric to deposits but in reverse, gated by a `_teeSignature` seam on the L1 portal (currently passed as `"0x"`). The seam exists so that a future TEE attestation can co-sign withdrawals; today it's a no-op. The L2 bridge burns the user's private balance and emits an L2→L1 message; the L1 portal accepts the message + (currently empty) signature and releases tokens.

### 2.5 Tag resolution (L2 path)

In addition to the L1 stealth path, ens-gateway also runs a flat "tag → L2 address" API used directly by the wallet for in-app sends:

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
| ens-gateway               | L2 address, viewing key node, spending pubkey, deposit cadence | Censor / serve wrong stealth address → user notices (no funds arrive) | Move funds (`recipientHash` and L2 contract binding prevent it).                |
| paylinkStorage            | Existence of links                                             | Refuse to serve                                                       | Decrypt payload (AES key lives in URL fragment).                                |
| email-registry            | Email ↔ proof events                                           | Censor JWK refresh → email paylinks become unclaimable                | Forge JWTs (Google signs them).                                                 |
| bridge-relayer            | Deposit/withdraw patterns                                      | Delay, censor, front-run                                              | Steal: any tampered hash fails consume on L2; users can self-serve sweep/claim. |
| fees (App-Attest backend) | Device approval requests                                       | Forge approvals up to 100/day on-chain cap (`MAX_DAILY_TX`)           | Drain FPC beyond contract limits; bypass nullifier replay.                      |
| ObsidionFPC operator      | FPC accounting                                                 | Pause sponsorship, rotate trusted roots/vkeys                         | Forge UltraHonk proofs.                                                         |
| Apple (App Attest root)   | Device attestations                                            | Forge device identity (catastrophic)                                  | Forge Schnorr backend sigs.                                                     |

**Cryptographic invariant.** Every flow has at least one on-chain binding (nullifier, recipient hash, contentHash, or note ownership) that prevents the relevant operator from redirecting funds — even if it is fully adversarial within its API surface.

### 2.7 QR / link contact handshake (serverless, Mode 1)

Two users become mutual contacts (and can then pay each other) by one scanning the other's QR. The handshake is **fully serverless and unencrypted by design**: there is no upload, no blob store, and no party that can revoke a code. Alice's app builds a self-contained packet, encodes it inline into the link fragment, and renders the QR offline; Bob's app reads it with no network call.

**Link.** `{name}.zk.money/connect#<base64url-cbor>`. The whole packet rides in the **hash fragment**, so it is never sent to any web server; the route (`/connect`) distinguishes a handshake link from a bare `{tag}.zk.money` user link. The `{name}` host is the sharer's tag and is **load-bearing for a registered (discoverable) user**: the scanner uses it for the registry cross-check (`verifyTag`), and the no-app web fallback resolves `{name}.zk.money/connect` to a stealth deposit address (web page + AASA/universal links are a deferred unit, but the name is carried now so they land without a format change). Only a non-discoverable / forward-compat sharer with no tag omits it (`zk.money/connect#…`); that link carries its receivable target in the packet's `stealthAddress`/`l2Address` instead, and skips the registry guard.

**Packet (codec in `@obsidion/front-core` — `handshakeInlineCodec.ts`).** CBOR with **integer map keys** + raw byte strings, base64url'd. Fields: `version` (`{format}:{chain}`, split into pinned `FORMAT_TO_CBOR`/`CHAIN_TO_CBOR` ints, independent of the `Network` enum order), `kind` (`"handshake"` today; `payment-request`/`privacy` reserved), `xmtpHandle` (20B), `uuid` (UUID v4 string at the TypeScript/API boundary, encoded as 16B on the wire), optional `stealthAddress` (20B), `l2Address` (32B), `time`. Decode is **fail-closed**: bad base64url/CBOR, an unknown format/chain/kind int, an unknown map key, a wrong byte length, a missing required field, or a malformed/zero address all collapse to one opaque reject — the codec is the single enforcement point, so the mobile scan hook and the `xmtp-bot` mirror share the same guarantee. A committed golden vector (`packages/front-core/test/handshake/fixtures/inline-golden-vector.json`) is read by both the front-core codec test and the bot's mirror test to lock the wire format.

**Flow.** (1) Alice mints: build packet → `encodeInline` → render QR, and record the `uuid` locally in `IssuedConnectStorage` (the per-uuid ledger, `{ createdAt }`, pruned after 7 days). (2) Bob scans → `decodeInline` (offline) → if the link carries a `name`, cross-check it against the registry (`verifyTag`) — a discoverable tag whose claimed address contradicts the registry is rejected as a spoof; a name-less link has no such guard (lower-trust, accepted) → add Alice as a `qr-scan` contact when an L2 address is known, or as a non-routable `pending-handshake` row keyed by her XMTP handle when only XMTP is known → fire a connect-back over XMTP carrying the `uuid`. (3) Alice's `ConnectBackReceiver` matches the `uuid` against her ledger, reverse-resolves Bob for display, adds him as a verified L2 contact when reverse resolution returns an L2 identity, or as a `pending-handshake` row when Bob is still XMTP-only, and removes the `uuid` (single-use). A later real-L2 add under the same tag/name upgrades the pending row. There is **no blob to revoke**.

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
| `TokenService`                                          | `transfer`, mint, event extraction.                                                                                                                                     |
| `PaylinkService`                                        | Per-flavor `EmailPaylinkProcessor`, `ZkpNamePaylinkProcessor`, `TwitterPaylinkProcessor`.                                                                               |
| `IdentityRegistryService`                               | zkPassport identity registration.                                                                                                                                       |
| `TokenBridgeService`                                    | L2 side of the bridge: `claim_private`, `claim_private_stealth_direct`, withdraw.                                                                                       |
| `ClientFeeService`                                      | Quotes + wires `AppAttestFeePaymentMethod` / `ZKAppAttestFeePaymentMethod`.                                                                                             |
| `EmailRegistryService`                                  | Email-proof contract calls.                                                                                                                                             |

`HTTP-only` clients (`PaylinkStorageClient`, `EmailRegistryStoreClient`) currently live in sdk by historical accident — they are documented as pending migration to front-core.

### 3.3 front-core — persistence + non-contract logic

`packages/front-core/src/core/`:

- **Storage:** `IStorageAdapter` interface plus `AccountStorage`, `TransactionStorage`, `BalanceStorage`, `TokenStorage`, `TokenPriceStorage`, `ContactStorage`, `DepositStorage`, `WithdrawalStorage`, `TxRaceStorage`, `PendingTxStore`. `EncryptedStorageAdapter` wraps any adapter with derived-key encryption.
- **NetworkStorage** is special: it calls `createAztecNodeClient` to validate a node URL via RPC. That is node RPC, not contract interaction, so it stays here.
- **Services:** `DepositTrackingService`, `WithdrawalTrackingService`, `BridgeActivityFeed`, `TxLifecycleService`, `TagService`, `MasterKeyVault`, `TestAlphaAuthService`, `GlobalEventEmitter`.
- **React hooks:** thin wrappers over the storage and services, used identically from any React surface.
- **Paylink create-result contract:** `usePaylink.createDirectPaylink` / `usePaylinkEmail.createEmailPaylink` carry submit evidence on the generic-failure path. A *post-submit* create failure (the deploy tx is already on-chain because `createPaylinkContract` returned a `txHash`, but a later patch / link-generation step throws) returns `submittedTrackingFailed: true` and leaves the synth row in its pre-mining state for the polling loop to reconcile — it is **not** mis-written `FAILED`. A true *pre-submit* failure (the tx never submitted) keeps the bare `{ success: false, error }` shape and writes `FAILED`. This generalizes the flag the `SubmittedPendingRecordPersistError` path already raised, so callers can treat any submit-evidence result as a non-retryable submitted state (re-tapping would double-escrow) and reserve retry affordances for the genuinely pre-submit case.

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
- `@obsidion/core`, `@obsidion/contracts`, `@obsidion/proving-progress` are consumed directly (no env-specific code).

**Wrappers** (`packages/mobile/obsidion/*`) re-export the corresponding upstream package after the overrides have re-pointed `@aztec/*` to forks — which is what gives the upstream code mobile-compatible deps without source modification.

**Metro resolution** aliases `@obsidion/core/types` and `@obsidion/core/constants` to source files so Metro does not fall through to compiled `dist/` paths.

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

### 3.5 Backend services

| Service            | Port | Stack                      | Owns                                                                                                                                |
| ------------------ | ---- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `address-registry` | 8082 | Express                    | Serves `deployed-contracts.json` (read-only).                                                                                       |
| `paylinkStorage`   | 5020 | Express + Zod              | Ephemeral in-memory paylink payload storage.                                                                                        |
| `email-registry`   | 5010 | Express                    | Google JWK rotation (4h cron), Mailgun webhook, prices cache, admin account + sponsorFPC for JWK sync txs.                          |
| `fees`             | 5040 | Express + @aztec/pxe + sdk | FPC deployment, fee-juice bridge, App-Attest approval issuance.                                                                     |
| `ens-gateway`      | 5030 | Express + Postgres         | CCIP-Read resolver, tag registry, App Attest attestation verification, SweepPoller. Can run TAG_RESOLVER_ONLY (skip stealth infra). |
| `bridge-relayer`   | 3457 | Express + Bun + Postgres   | Stealth deposit sweep (CREATE2 factory deploy + portal call), L2 claim, L1 withdraw.                                                |

The address-registry pattern decouples deploys from code: services read contract addresses at startup from `ADDRESS_REGISTRY_URL`, not from hard-coded constants.

### 3.6 L1 contracts

`packages/l1-bridge/contracts/` (Solidity, Forge):

- `StealthDepositFactory.sol` — CREATE2 factory; salts derived from recipientHash/stealthTag.
- `StealthDeposit.sol` — single-shot constructor that sweeps + calls portal.
- `ObsidionTokenPortal.sol` — L1↔L2 token portal, builds Aztec L1→L2 messages with `recipientHash`-bound `contentHash`.
- `EnrollmentPortal.sol` — stores App Attest pubkeys.
- `ObsidionStealthResolver.sol` — ENSIP-10 wildcard resolver, EIP-3668 CCIP-Read.

Deployed via Forge scripts; addresses surface in `deployed-contracts.json` under `l1Addresses`.

### 3.7 Cross-package data flow examples

**Send tokens** — SwiftUI Confirm Send → RN bridge → `usePaymentFlow` hook in `wallet-mobile/src` → `TokenService.sendToken` (sdk) → `ObsidionAccountEntrypoint.createTxExecutionRequest` (sdk) → `authProvider.getSignature` (front-core + mobile platform adapter) → `proveTxWithProgress` (sdk) emits via `provingProgress` → `node.sendTx` → `PendingTxStore` (front-core) → `TxLifecycleService` (front-core) polls → `TransactionStorage` updates → `globalEventEmitter` → Activity tab re-renders.

**Create paylink** — Create-Paylink SwiftUI → `useCreatePaylink` → `PaylinkService.createPaylink` (sdk) builds + deploys escrow contract → `paylinkEmail.methods.constructor` → `PaylinkStorageClient.put` (sdk for now) → returns URL.

**L1 stealth deposit** — "Add Funds" SwiftUI → `DepositAddressService.getStealthAddress` → ens-gateway `POST /deposit-address` → `DepositStorage.add` (front-core) → user sends ERC-20 → ens-gateway `SweepPoller` detects balance → bridge-relayer `POST /sweep-stealth` → `StealthDepositFactory.deploy` (L1) → `ObsidionTokenPortal.depositToAztec` (L1) → L1→L2 message → `bridge.claim_private_stealth_direct` (L2) → `WithdrawalTrackingService` patches `DepositStorage` → `BridgeActivityFeed` re-emits → SwiftUI Activity feed updates.

**Lazy-start simulation (confirm gate)** — For SEND, `usePaymentFlow` (driving the shared `useLazyPrepare` hook) starts the send pipeline speculatively the moment the confirmation modal mounts, instead of on the Confirm tap, to overlap simulation with the user's dwell time on the modal. The speculative prepare is single-flighted on a stable input fingerprint (recipient tag, amount, token address), so balance-driven re-renders do not re-arm it for the same input. The wallet's PXE is built with auto-sync disabled so the wallet alone owns sync cadence: `sendTx` syncs once at entry and pins that anchor block for the rest of the send, holding note selection, simulation, and proving on one frozen chain state even as new blocks arrive during the dwell. `ObsidionWallet.sendTx` accepts an optional `confirmGate: Promise`; when present it runs sync + kernelless pre-simulation + staged TEE finalize + gas estimation + (zero-witness, non-passkey) authwit capture — work that needs no passkey, opens no proving scope, and submits nothing — then `await`s the gate immediately before `tryParkedFastPath`/`buildSendRequest` (the first step that can sign or submit). The Confirm tap resolves the gate (→ passkey signature in `ObsidionAccountEntrypoint.createTxExecutionRequest` → prove → `node.sendTx`); the confirmation modal's X/dismiss (the only off-chain-cancel affordance — there is no separate Cancel button), a ~45s TTL, app-background, input-change, or unmount reject it with `makeAbortError`, a pure off-chain teardown that releases the anchor pin via `sendTx`'s prelude-abort `finally` and cancels the speculative pre-submit synth row. The speculative leg runs `silent` so no PROVING/FAILED status is emitted before Confirm (the post-confirm activity row is driven by the wallet-boundary `provingProgress` stages + the `TxLifecycleService` synth-row bridge, the same pattern paylink-create already uses). This hides the high-variance pre-confirm phase (sim + TEE finalize, ~5–25s in benchmarks) behind dwell time, leaving the stable post-confirm floor (passkey + user/kernel witgen + proving, ~15–17s). `confirmGate`/`silent` thread UI→SDK as `useTokenAction.sendToken` → `TokenService.sendToken` → `ServiceBase.sendAndWait` (merged send options) → `wallet.sendTx`. WITHDRAW (`useWithdrawFlow` → `exitToL1Private`) mirrors this for its confirm-screen dwell through the same `useLazyPrepare` hook: a prepare effect on `step === "confirm"` runs `startWithdraw` speculatively with `confirmGate` + `silent`, the Confirm tap (`submit`) resolves the gate, and dismiss/back (`reset`)/TTL/unmount reject it. Because the withdraw row is persisted before the gate-park, teardown is partitioned into two disjoint windows: the pre-gate-park window is owned by the existing `isCancelled` gate → marked-abort catch (`store.remove`), and the parked-on-gate window (`prepareAwaitingGateRef`) by `teardownPrepare` (the plain-`AbortError` catch defers to `onAbortDrained` and does not remove); `store.remove` is idempotent so the overlap is benign. Under `silent` the `detailedStatus` listener still advances (wallet-boundary `stage-start` emits are unconditional) and the detached continuation re-emits the `silent`-suppressed `emitStageComplete(Mining)`. PAYLINK-CREATE (direct and email-protected paylinks) also lazy-starts through the same shared `useLazyPrepare` hook (the bespoke per-attempt `LazyPaylinkAttempt` model is retired — single-flight now, one tested race implementation across SEND/WITHDRAW/PAYLINK-CREATE). At this stage the confirm dwell is still SwiftUI-native (the `PaymentLinkConfirmSheet`) and the native Swift still owns the `amount → confirm` step transition, so the arm/teardown is still triggered by the existing native confirm-sheet events rather than a React-owned step (lifting the step into React is a follow-up): `onConfirmMount(draft)` (fired from the sheet's `.onAppear`, same payload as `onSendTap`) calls `armPrepare(paylinkFingerprint(draft))`, and `onConfirmDismiss(draft)` calls `teardownPrepare("dismiss")` behind a component-side `armedFingerprintRef` guard so a stale/out-of-order dismiss from a prior presentation cannot tear down a newer arm. The single registered runner (`registerRunPrepare`) merges the former lazy continuation and the eager `handleSendTap` body, mirroring SEND's `startSend`: it sets a synchronous in-flight boolean first, mints a `Symbol` attempt-token, `await`s `startTrackingTx` (a pre-row resume-check returns on token mismatch — no synth row yet), sets `confirmContextRef` + `paylinkIdsRef`, then forwards `confirmGate` + `isCancelled` (token mismatch) + `onRowPersisted` + `onPreDispatchAbortTerminalized` into `createDirectPaylink`/`createEmailPaylink`. Because paylink's row is born inside the SDK (`recordPreSubmitPaylinkRow`, signalled by `onRowPersisted`) rather than before the gate-park, the runner marks the awaiting-gate window by writing `prepareAwaitingGateRef.current = true` inside `onRowPersisted` and clears it in a `finally` around the create; `teardownRow` then writes the single CANCELLED only when `awaitingGate` is true, but nulls `confirmContextRef`/`paylinkIdsRef`/the boolean on every teardown (else a teardown landing before `onRowPersisted` would leak those refs and wedge `canStartEager`). The runner dispatches the create result by shape, not a blanket post-await token guard: an `AbortError` result is a defensive no-op (cleanup is owned by a seam — `teardownRow`, or `onPreDispatchAbortTerminalized` for the pre-prove-scope window where `useInFlowCancel`'s `onAbortDrained` never fires, or `onAbortDrained` for the active-prove window); a success / `submittedTrackingFailed` / clipboard-fail result (on-chain evidence) processes its UI terminal unconditionally and clears the refs (`settleConfirmed` only on success); a generic `{ success: false, error }` failure (genuinely pre-submit — a post-submit failure carries `submittedTrackingFailed` instead) clears the refs idempotently but writes the error UI only when the attempt-token still matches (a token-mismatched generic failure is a stale run whose tx never submitted — dropping its UI write avoids clobbering a fresh attempt). `canStartEager` is `!(confirmInFlightRef.current || confirmContextRef.current !== null)` — the boolean for synchronous double-tap protection, the held context for post-cancel drain protection. Confirm (`onSendTap` → `handleSendTap`) calls `resolveConfirm()` (resolving a live speculative gate, or eager-starting the runner via `canStartEager` when no live prepare exists — TTL-expired or Confirm-before-arm); a post-confirm Back resets the UI + token + boolean synchronously (mirroring SEND's `cancel()` wrapper) while deferring the ids/drain-guard clear to a seam. The confirm sheet (`PaymentLinkConfirmSheet`) is read-only (it renders the frozen `draft`, no editable fields), so the armed fingerprint equals the confirm fingerprint by construction — this load-bearing invariant is what makes `resolveConfirm`'s gate-resolve safe without re-checking the fingerprint at Confirm time. X/Twitter-protected create stays entirely outside the lazy path: the arm excludes it and `handleSendTap` branches it before `resolveConfirm`, preserving today's mint-queueId + write-CANCELLED + "not yet supported" behavior (the CANCELLED row is user-visible Activity state). Paylink CLAIM/REFUND remain out of scope. `EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH` gates `[LazySim]` lifecycle logs in `sendTx` + `usePaymentFlow` + `useWithdrawFlow` + `SendFundsLinkNative`; the SEND/withdraw/paylink shared lazy-start primitives (`Deferred`/`makeDeferred`/`fingerprint`/TTL/`lazyLog`) live in `src/hooks/lazyStart.ts`, and the SEND + WITHDRAW speculative-prepare **orchestration** (the five lazy refs, single-flight prepare-arm, confirm-resolve, TTL, and `teardownPrepare`) is consolidated in the shared `useLazyPrepare` hook (`src/hooks/useLazyPrepare.ts`) — each flow keeps its own confirm-step effect (or, for PAYLINK at this stage, its native-event arm/teardown adapters) and supplies its flow-specific seams (fingerprint inputs, the `startSend`/`startWithdraw`/`runPaylinkCreate` runner registered post-definition via `registerRunPrepare`, row cleanup, the reentrance guard, the `settleConfirmed` on success for the flows with a success terminal, and the "sending" UI transition) as callbacks. PAYLINK-CREATE now consumes the shared hook too (driven by the native confirm-sheet events at this stage), keeping only its X/Twitter unsupported path and CLAIM/REFUND outside it. Full design: `docs/plans/2026-06-22-001-feat-lazy-start-simulation-plan.md`, `docs/plans/2026-06-23-002-feat-lazy-start-paylink-withdraw-plan.md`, `docs/plans/2026-06-26-001-refactor-paylink-universal-lazy-prepare-plan.md`.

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
| `backend/*`            | per-service `vitest.config.ts`                                                                                               | `paylinkStorage`, `fees`, `ens-gateway`, `email-registry`, `bridge-relayer`.       |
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
| `ci-postgres.yml`            | push, PR                                       | Two jobs: `ens-gateway` (starts Anvil, runs vitest) and `email-registry` (vitest).                                                                                                                                                                                                                                                                                                                                                               |
| `ci-sandbox.yml`             | push, PR                                       | Sequential: `build-contracts` (cached) → `contracts-unit` → `sdk-tests` (with sandbox + Postgres; sub-tests: alpha_account, email registries, identity, token, paylink variants) → `fees` → `bridge-relayer` → `front-core`.                                                                                                                                                                                                                     |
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

### 5.1 What is not here

The repo has **no Terraform, Pulumi, Helm, Kubernetes manifests, Dockerfiles, fly.toml, render.yaml, or eas.json**. There is no Fastlane setup and no `.tool-versions`. There is no documented TestFlight pipeline. Deployment of backend services is left to the operator.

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
- **Release defenses:** the app refuses to run with `IS_TEST_ACCOUNT=true` in a release configuration.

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
