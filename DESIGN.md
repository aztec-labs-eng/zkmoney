# Obsidion Wallet — Technical Design

Aztec-based privacy wallet. Mobile-first (full PXE on-device with native ZK proving), backed by a
small fleet of Express services and a Solidity L1 bridge.

- **Aztec SDK:** `v4.3.0-nightly.20260513`
- **Default network:** testnet (`v4.testnet.rpc.aztec-labs.com`)
- **Repo layout:** strict layered monorepo, six on-tree layers (`core → contracts → sdk → front-core → wallet-mobile`) plus backend services and `l1-bridge` (Solidity + TS).
- **This doc reflects branch `alpha`.** Cross-impl parity vectors and the selector-parity gates referenced in some commits live on `mitch/match-oxide-interface` and are not yet on `alpha`.

---

## 1. High-Level Overview

### What the product is

A privacy-preserving wallet that lets a user:

1. Hold ERC-20 value as **private notes on Aztec L2** (USDC, EURC, etc.).
2. **Deposit from L1** by sending tokens to a stealth address derived from an ENS name; the
   bridge-relayer sweeps and claims on L2 automatically. The user needs neither L1 gas nor L1
   secrets.
3. **Withdraw to L1** through the same portal.
4. **Send to humans, not addresses** — via human-readable tags (`alice.zk.money`), email, X/Twitter
   handle, or zkPassport-attested name. Recipients claim via JWT, zkTLS, or zkPassport proofs.
5. **Pay L2 fees without holding L2 gas** — via either a simple sponsor FPC or the Obsidion FPC,
   which sponsors transactions in exchange for an App Attest-verified device approval (signed by the
   backend) or a zkPassport-cert-chain recursive proof.
6. **Recover from a lost passkey** using the master secret key stored in iCloud Keychain.

The wallet is "mobile-first": packaging treats the iOS app as the primary runtime. Backend services
exist only to perform tasks that are either impossible from-device (L1 sweeping, tag DNS, email JWK
rotation) or expensive (CCIP-Read stealth address generation, fee-payer rate limiting).

### What it is not

- **Not a custodian.** No backend has user signing keys. Every backend can refuse or delay service;
  none can move funds.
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
| `@obsidion/oidc-jwks`            | Aztec-free leaf (deps `ox`/`zod`/`@zkpassport/poseidon2` only): OIDC discovery, JWKS fetch, `deriveJwkId`, per-issuer fingerprint. Bundled by the SDK-free JWK probe Lambda; the SDK does not depend on it.                              |
| `packages/l1-bridge`             | Solidity contracts (`StealthDepositFactory`, `StealthDeposit`, `ObsidionTokenPortal`, `EnrollmentPortal`, `ObsidionStealthResolver`) + TS utils.             |
| `packages/backend/*`             | Five Express services (address-registry, email-registry, fees, ens-gateway, bridge-relayer).                                                                 |
| `packages/mobile/wallet-mobile`  | Nested pnpm workspace. React Native + Expo + SwiftUI native screens + JSI Rust prover/simulator + on-device SQLite PXE store.                                |
| `packages/mobile/{aztec,noir}/*` | Forks of `@aztec/{foundation,bb.js,noir-acvm_js,noir-noirc_abi,simulator}` that replace WASM with JSI Rust.                                                  |

---

## 2. Core Protocol

This section describes every flow end-to-end: who signs what, what is checked, and where trust
lives. Edge cases are called out inline.

### 2.1 Account model — `ObsidionAccountAlpha`

A non-modular Aztec account contract with inline signature verification (the older modular design
delegated to module contracts and cost ~107k extra gates per tx).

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

- `enabled_keys: Map<Field, SinglePrivateImmutable<BoolNote>>` — keyed by
  `poseidon2(pubkey_x_packed, pubkey_y_packed)` with `DOM_SEP__ALPHA_KEY_ID`.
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

The account verifies the signature directly against the witness pubkey, then asserts that pubkey is
enabled (its `key_id` exists in `enabled_keys`).

**Edge case: setup vs entrypoint.** `entrypoint_setup` is the _only_ path that can flip
`is_initialized` and enable the first key. Subsequent calls to `entrypoint_setup` will fail because
`is_initialized` cannot be written twice. There is a matching `recover_account_setup` for accounts
that were never initialized — needed because a user can lose their passkey before ever sending a tx.

#### 2.1.1 Recovery via master-secret-key derivation

Problem: passkeys are domain-bound. If `obsidion.xyz` is unreachable (or the user's iCloud Keychain
doesn't have the passkey on a new device), the user cannot sign. They _can_, however, still have the
master secret key (stored in iCloud Keychain on the original device; the master key has its own
backup path).

Derivation chain (off-circuit, in TypeScript):

```
master_secret_key
  ├── SHA-512 → nsk_m   →  npk_m   (nullifier secret/public)
  ├── SHA-512 → ivsk_m  →  ivpk_m  (incoming viewing)
  ├── SHA-512 → ovsk_m  →  ovpk_m  (outgoing viewing — low sensitivity)
  └── SHA-512 → tsk_m   →  tpk_m   (tagging — negligible sensitivity)
```

`recover_account` takes `(ovsk_m, tsk_m)` as secret scalars and `(npk_m, ivpk_m)` as public-key
_hints_. In-circuit:

1. Derive `ovpk_m = G * ovsk_m`, `tpk_m = G * tsk_m` (fixed-base scalar mul).
2. Recompute `AztecAddress::compute({npk_m, ivpk_m, ovpk_m, tpk_m}, partial_address)`.
3. Assert it equals `self.address`.
4. `_enable_key(new_pub_key_x, new_pub_key_y)`.

Step 2 transitively proves knowledge of the master secret: only someone who can derive `ovsk_m` and
`tsk_m` can produce an address that matches.

**Trust assumption:** the master secret never leaves the device. The mobile app gates reads of it
behind Face ID (`MobileAlphaAuthService` → `SecureKeys.*` JSI bindings → iOS Keychain). In test mode
it sits in plain `AsyncStorage` — that is why a release build refuses to run with
`IS_TEST_ACCOUNT=true`.

### 2.2 Fee payment

L2 transactions pay fees in "fee juice". The wallet uses one of two fee-payment contracts (FPCs),
chosen at tx-build time by `ClientFeeService`.

#### 2.2.1 SponsorFPC (simple)

The vanilla Aztec sponsor pattern. The FPC pays fees unconditionally on behalf of any caller. Used
in dev/simulator mode and as a fallback. Configured via `EXPO_PUBLIC_USE_SPONSOR_FPC=true`. NEVER TO
BE AVAILABLE IN PRODUCTION

#### 2.2.2 ObsidionFPC with `fee_entrypoint_sponsor_zk`

Goal: same outcome, no backend in the loop. The device proves it owns a Grumpkin private key bound
to a zkPassport-attested certificate chain rooted in a trusted CA.

Per-tx the FPC verifies:

1. `gas ≤ max_fee`.
2. `tpkMHash` derived from `msg_sender()` matches the one bound in the proof.
3. `certChainVkeyHash ∈ trusted_vkeys` (delayed-mutable list).
4. `rootCaHash ∈ trusted_roots` (delayed-mutable list).
5. Recursive UltraHonk proof of the cert chain (500 Fields).
6. Grumpkin pubkey is on-curve.
7. Date freshness: `date == pack_date(anchor_date)` and within 1 hour.
8. Schnorr signature over `Poseidon2WithSeparator([date, tx_index, tpkMHash], selector)` with the
   user's Grumpkin pubkey.
9. Emit the same nullifier shape for replay protection.

Two entrypoint shapes:

- `fee_entrypoint_sponsor_zk` — user's account is at the top of the stack and drives execution; FPC
  pays in setup phase.

**Sensitivity:** the device cache holds the Grumpkin private key and the cert chain proof; both are
loaded from secure storage per-session.

### 2.3 Paylink — three flavors

A paylink lets a sender escrow tokens against an off-chain identity claim. All three flavors share a
pipeline:

1. **Sender** computes a flavor-specific commitment to the recipient identity.
2. Deploys a small per-paylink escrow contract via `PaylinkService`. The constructor takes
   `(amount, commitment_hash, token, [registry,] from_claimable, until_claimable)` and emits a
   private log containing the ciphertext payload.
3. Generates a self-contained sharable URL: `https://paylink.zk.money/#<base64url-cbor>` (host
   overridable via `PAYLINK_DOMAIN`). The minimal reconstruction payload —
   `{secret, initHash, txHash, paylinkType, amount, commitment?, taggingPublicKey}` — rides inline
   in the URL fragment as plaintext CBOR
   (`packages/sdk/src/services/paylink/paylinkInlineCodec.ts`). Every paylink uses a separate
   tagging secret (kept by the creator), so its tagging key is never derived from `secret`;
   `taggingPublicKey` is therefore always carried and is the _only_ public key the link holds — the
   recipient derives the other three master public keys (nullifier, incoming-viewing,
   outgoing-viewing) from `secret`, combines them with `taggingPublicKey` to reconstruct the
   address, and never learns the tagging secret. There is no server and no encryption: the link is a
   bearer secret, so an encryption layer protected nothing. The fragment is never sent to a host,
   keeping the payload out of request logs and `Referer` headers.
4. **Recipient** opens the link, decodes the fragment locally (no network call), and reconstructs
   the escrow contract address. Claimable balance, token, and claim window are read from the
   on-chain note.
5. Recipient calls `claim(...flavor_proof...)`. The contract verifies the flavor proof commits to
   the recipient's identity, nullifies the paylink note (marking it "claimed"), and transfers tokens
   to the recipient.

| Flavor                      | Identity → commitment                                                                            | Claim proof                                                      | Registry contract?       |
| --------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------ |
| **Email** (`sendToEmail`)   | `poseidon2(31-byte little-endian packed email bytes)`, fixed 3-field domain for `EMAIL_LEN = 64` | Google/Apple zkJWT; packed `iss`/`sub`/`email`/`aud` commitments | Yes (`OidcKeyRegistry`)  |
| **zkpName** (`zkpEscrow`)   | `getDiscloseParameterCommitment(mask, "LASTNAME<<FIRSTNAME")` (zkPassport MRZ)                   | zkPassport outer-circuit proof bundle                            | Yes (`identityRegistry`) |
| **Twitter** (`twitter_tls`) | `sha256("\"username\"")`                                                                         | zkTLS attestation over a signed Twitter API response             | No                       |
| Direct                      | 0                                                                                                | N/A                                                              | No                       |

**Refunds:** the constructor takes `from_claimable` and `until_claimable` timestamps. If the
recipient never claims, the depositor can claim back. Refund is depositor-only and rebuilds the
paylink key material from `secret` plus the **tagging secret** the depositor stored at create time
(`createPaylinkContract` returns the tagging secret to the depositor; it is never placed in the
share link), so the reconstructed address matches the deposit's and the spend carries the real
master tagging secret key. A claimant instead reconstructs the address from `secret` + the
`taggingPublicKey` carried in the link and never needs the tagging secret. On mobile the depositor's
tagging secret is persisted on the stored paylink row (`PaylinkTransaction.taggingSecret`) so a
refund works across sessions.

**Direct paylink note sync:** `PaylinkService.sync_notes` wraps PaylinkDirect's `sync_note()`
`#[utility]` read — reconstructs the escrow contract in the PXE and runs `view_note` without
spending the note. Used on cold reconstruct paths (benchmark / claim prep) to discover the escrow
note before claim or refund. Returns a display-ready `PaylinkNoteView`: raw on-chain fields plus
`amount`, `claimableFrom`/`claimableUntil`, `validUntil` (ISO), `expiresAt`, and claim-window flags
(`isInGracePeriod`, `isClaimable`, `isExpired`, `status`).

**Self-tagged deposit notes (cold claim):** the create deposit is dispatched with
`sendMessagesAs = paylink` (`createPaylinkContract`), so the balance note is tagged
`(paylink → paylink)` rather than `(creator → paylink)`. PXE note discovery scans
`getSenders() ∪ keyStore.getAccounts()`, and reconstructing the paylink installs it as a keystore
account — so a cold claimer discovers the note from the link alone, with no
`registerSender(creator)`. The same tx-level tag sender also flips the creator's change note to
`(paylink → creator)`; its discovery then depends on the creator's paylink registration being live
at the next balance sync (refund reconstructs the paylink first, so it is unaffected). Speed-up of a
pending create would re-tag `(creator → paylink)` — currently UI-unreachable, so left as a guarded
TODO rather than threaded through `PendingTxRecord`.

**OIDC key registry (`OidcKeyRegistry`, ULT-79):** the email flavor's zkJWT proof is verified
against an on-chain registry of trusted Apple/Google JWKS. The zkJWT circuit emits the issuer hash
`h_iss` (7th public input, packed identically to the registry's `processIssuer`), and keys are
scoped per issuer behind a monotonic generation counter — validity is
`jwks_allowlist[poseidon2(h_iss, gen, jwk_id)]` at the issuer's current `gen`. Rotation is one
atomic `set_issuer_jwks(h_iss, [jwk_id; MAX_KEYS_PER_ISSUER=10], count)` call that bumps the
generation and rewrites the whole current set; invalidating an issuer is bumping the generation with
no writes (O(1)). The generation lives on-chain only and is never a proof input, so even when a
re-sync re-lists keys it keeps already-issued proofs valid — and the off-chain oracle (ULT-80) only
re-lists on a real key change, so routine no-change cycles write nothing on-chain. That oracle is a
change-gated **probe/commit** split: a lightweight probe discovers each issuer's `jwks_uri`,
fingerprints the live key set, and triggers a heavy commit task only when the set actually changed;
additions commit immediately, removals are held until confirmed absent (add-fast / remove-safe), and
the oracle never commits `count==0` (full invalidation stays guardian-only) — see §3.5. Two roles: a
hot **operator** (the commit task) rotates keys/auds; a cold **guardian** can invalidate issuers,
pause claims, and rotate the operator, but cannot write keys. `PaylinkEmail` binds the registry
address + zkJWT `vkey_hash` at deposit and reads them at claim. (The contract is `OidcKeyRegistry`;
the backend service that maintains it keeps the deployment name `email-registry` — see §3.5.)

**Email commitment migration:** zkJWT email claims now hash bounded strings by packing bytes into
31-byte little-endian field chunks and hashing the fixed max chunk count for each claim (`iss`: 2,
`sub`/`email`: 3, `aud`: 5). Bytes at or beyond the actual JWT claim length are ignored while
packing. This deliberately changes `pre_email_hash`, `sub_hash`, `email_hash`, `aud_hash`, and
`h_iss`, so old email paylinks, zkJWT proof caches, registry `sub_hash` mappings, and allowlist
entries must be reseeded rather than migrated in place.

**Claim status model:** "claimed" is _not_ a stored bit. It's `nullifierExists(paylinkNullifier)` —
derived from the nullifier tree. This prevents double-claim trivially.

**No backend:** paylinks are fully serverless — the payload lives only in the link, nothing is
stored off-device. The decoder fails closed on malformed/oversized fragments (hard ≤512-byte cap
before CBOR decode). A leaked link is recoverable by the sender via the on-chain `refund_pre_claim`
/ `refund_post_claim` path.

**Pending follow-ups** documented in `docs/paylink/`:

- `PaylinkService.getClaimService()` currently routes only `twitter`.
- `CONTRACT_CLASS_IDS` has placeholders for non-twitter flavors.

### 2.4 L1↔L2 token bridge

CEX-style deposits: the user transfers tokens to an L1 address; everything else is automated by the
bridge-relayer. There is one live deposit flow — CREATE2 stealth — described below.

#### 2.4.1 CREATE2 stealth deposit + ENS resolution

For maximum L1 privacy: each ENS lookup of `alice.zk.money` resolves to a _fresh_ L1 stealth deposit
address. Same recipient on L2, unlinkable on L1.

`ens-gateway` implements ENSIP-10 wildcard + EIP-3668 CCIP-Read on a Sepolia resolver
(`ObsidionStealthResolver`):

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

`SweepPoller` (background loop in the gateway) polls each persisted stealth deposit address; on
funding, POSTs to bridge-relayer `/sweep-stealth`. Relayer calls
`StealthDepositFactory.deploy(salt, recipientHash, refundAddr, token, portal)`; the constructor
checks the balance and immediately calls `portal.depositToAztec` — a single L1 tx deploys, sweeps,
and bridges.

On L2 the relayer claims via
`bridge.claim_private_stealth_direct(token, portal, ..., recipientHash, stealthTag, nonce, leafIndex)`.
The Noir contract recomputes `stealthTag` from the user's published viewing parameters, asserts it
matches, then mints.

**Registration.** Alice POSTs
`{username, spendingPublicKey, l2Address, viewingKeyNodeXpriv, signature}` to `/register-tag`.
Gateway:

1. ENSIP-normalizes the username.
2. Validates secp256k1 point + HDKey xpriv.
3. Recomputes `messageHash = sha256("OBSIDION_ENS_REGISTER:" || ...)` and verifies the ECDSA
   signature against `spendingPublicKey`.
4. Persists in `PgUserStore`.

**Gateway is honest-but-curious.** It holds the viewing key node, the spending public key, and the
L2 address. It can correlate every stealth address back to the user — but it cannot move funds. If
gateway integrity matters more than liveness for a given user, the user can rotate to a different
gateway or increment the derivation index manually.

#### 2.4.2 Withdrawals

Symmetric to deposits but in reverse, gated by a `_teeSignature` seam on the L1 portal (currently
passed as `"0x"`). The seam exists so that a future TEE attestation can co-sign withdrawals; today
it's a no-op. The L2 bridge burns the user's private balance and emits an L2→L1 message; the L1
portal accepts the message + (currently empty) signature and releases tokens.

### 2.5 Tag resolution (L2 path)

In addition to the L1 stealth path, ens-gateway also runs a flat "tag → L2 address" API used
directly by the wallet for in-app sends:

| Route                                           | Purpose                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------ |
| `POST /register-tag`                            | Bind a tag to an L2 address (same flow as ENS registration above). |
| `GET /lookup/:tag`                              | Availability check.                                                |
| `GET /resolve-l2/:tag`                          | Tag → L2 address.                                                  |
| `PUT /update-tag`                               | Rename.                                                            |
| `GET /resolve-owner/:tag`, `/resolve-xmtp/:tag` | Variants used by XMTP and L1-owner UIs.                            |

This path is _not_ private from the gateway operator — it directly maps `@alice` to a stable L2
address.

### 2.6 Trust model summary

| Operator                  | Honest-but-curious learns                                      | If malicious, can                                                     | Cannot                                                                          |
| ------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| ens-gateway               | L2 address, viewing key node, spending pubkey, deposit cadence | Censor / serve wrong stealth address → user notices (no funds arrive) | Move funds (`recipientHash` and L2 contract binding prevent it).                |
| email/OIDC registry       | Email proof events, allowed issuers/clients/keys               | Censor JWK/AUD refresh → email paylinks become unclaimable            | Forge JWTs (Google/Apple sign them). The JWK probe holds no signing secret (`runtime_secret_arns=[]`); only the operator (commit task) writes keys, and `ecs:RunTask` is fenced to the single commit task-def + cluster. The `count==0` operator-contract guardrail stays an off-chain guard only (deferred hardening). |
| bridge-relayer            | Deposit/withdraw patterns                                      | Delay, censor, front-run                                              | Steal: any tampered hash fails consume on L2; users can self-serve sweep/claim. |
| fees (App-Attest backend) | Device approval requests                                       | Forge approvals up to 20/day on-chain cap                             | Drain FPC beyond contract limits; bypass nullifier replay.                      |
| ObsidionFPC operator      | FPC accounting                                                 | Pause sponsorship, rotate trusted roots/vkeys                         | Forge UltraHonk proofs.                                                         |
| Apple (App Attest root)   | Device attestations                                            | Forge device identity (catastrophic)                                  | Forge Schnorr backend sigs.                                                     |

**Cryptographic invariant.** Every flow has at least one on-chain binding (nullifier, recipient
hash, contentHash, or note ownership) that prevents the relevant operator from redirecting funds —
even if it is fully adversarial within its API surface.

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
- Calls `contract.methods.X()` → **sdk** (note: node RPC alone is _not_ sdk).
- Persists state, talks HTTP, transforms data without contract calls → **front-core**.
- Imports `react-native`, `expo*`, JSI bindings, mounts SwiftUI → **wallet-mobile**.

`@obsidion/core` is the lever that lets backend services typecheck without first building Noir
artifacts. It has zero workspace deps and pulls `@aztec/*` through `peerDependencies` only.

`@obsidion/oidc-jwks` (`packages/oidc-jwks/`) is a second, sibling leaf added by ULT-80: OIDC `.well-known` discovery + JWKS fetch + `deriveJwkId` (copied from the SDK, golden-vector pinned) + a per-issuer SHA-256 fingerprint. It is **Aztec-free** but is not `core` — it carries `ox`/`zod`/`@zkpassport/poseidon2` runtime deps, which core forbids. It exists so the SDK-free JWK probe Lambda can bundle discovery/fingerprint without dragging in `@aztec/*`; the SDK keeps its own `deriveJwkId` and does **not** depend on the leaf (the golden vector pins the two copies together).

### 3.2 SDK — direct contract callers

`packages/sdk/src/`:

| Class                                                   | Calls                                                                                                                                                                   |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ObsidionAccount`, `ObsidionAccountContractManager`     | Account state orchestration.                                                                                                                                            |
| `ObsidionAccountEntrypoint` (`obsidion/alpha/account/`) | Builds `TxExecutionRequest`, signs via `authProvider.getSignature()`, drives `entrypoint_contract.methods.execute`. Supports `isSetup`, `cancellable`, intent variants. |
| `ProvenTx`, `proveTxWithProgress`                       | Wraps proving with `proving-progress` event emission.                                                                                                                   |
| `TokenService`                                          | `transfer`, mint, event extraction.                                                                                                                                     |
| `PaylinkService`                                        | Per-flavor processors; `sync_notes` (direct) wraps PaylinkDirect `sync_note()` for PXE note discovery.                                                                  |
| `IdentityRegistryService`                               | zkPassport identity registration.                                                                                                                                       |
| `TokenBridgeService`                                    | L2 side of the bridge: `claim_private`, `claim_private_stealth_direct`, withdraw.                                                                                       |
| `ClientFeeService`                                      | Quotes + wires `AppAttestFeePaymentMethod` / `ZKAppAttestFeePaymentMethod`.                                                                                             |
| `OidcKeyRegistryService`                                | `OidcKeyRegistry` JWKS/aud checks — issuer-scoped `is_valid_jwk(h_iss, jwk_id)`, `is_aud_allowed` (pre-validate cached zkJWT proofs before reuse).                      |

### 3.3 front-core — persistence + non-contract logic

`packages/front-core/src/core/`:

- **Storage:** `IStorageAdapter` interface plus `AccountStorage`, `TransactionStorage`,
  `BalanceStorage`, `TokenStorage`, `TokenPriceStorage`, `ContactStorage`, `DepositStorage`,
  `WithdrawalStorage`, `TxRaceStorage`, `PendingTxStore`. `EncryptedStorageAdapter` wraps any
  adapter with derived-key encryption.
- **NetworkStorage** is special: it calls `createAztecNodeClient` to validate a node URL via RPC.
  That is node RPC, not contract interaction, so it stays here.
- **Services:** `DepositTrackingService`, `WithdrawalTrackingService`, `BridgeActivityFeed`,
  `TxLifecycleService`, `TagService`, `MasterKeyVault`, `TestAlphaAuthService`,
  `GlobalEventEmitter`.
- **React hooks:** thin wrappers over the storage and services, used identically from any React
  surface.

### 3.4 Mobile

`packages/mobile/` is a nested pnpm workspace with its own lockfile and a `pnpm.overrides` block
that swaps Aztec packages for the JSI forks at install time.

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
- `@obsidion/core`, `@obsidion/contracts`, `@obsidion/proving-progress` are consumed directly (no
  env-specific code).

**Wrappers** (`packages/mobile/obsidion/*`) re-export the corresponding upstream package after the
overrides have re-pointed `@aztec/*` to forks — which is what gives the upstream code
mobile-compatible deps without source modification.

**Metro resolution** aliases `@obsidion/core/types` and `@obsidion/core/constants` to source files
so Metro does not fall through to compiled `dist/` paths.

#### 3.4.1 On-device PXE bootstrap

`packages/mobile/wallet-mobile/app/_layout.tsx` (RootLayout → PXEInitializer):

```ts
const simulator = new ACVMRNSimulator() // JSI Rust
const prover = new BBRNPrivateKernelProver(simulator) // JSI Rust → Barretenberg C++
const store = await createStore("pxe_data", { dataDirectory }) // SQLite (op-sqlite)
await initializePXE({ prover, store, simulator, pendingTxStore, masterKeyProvider })
```

The encrypted `PendingTxStore` and `TxRaceStorage` use `EncryptedStorageAdapter` +
`MskDerivedCryptoProvider`, which derives the storage key from the unlocked master secret key.
`TxLifecycleService.attach` wires `provingProgress` events into the React UI and resumes any pending
transactions and races from the previous session.

In test mode the auth service is `TestAlphaAuthService` + `TestModeAsyncStorageMasterKeyVault`
(plain AsyncStorage, ECDSA K256). In production it's `MobileAlphaAuthService` → `SecureKeys.*` JSI
bindings → iOS Keychain (Face-ID-gated).

#### 3.4.2 SwiftUI native screens via Expo Modules

UI is SwiftUI hosted by Expo Modules, not React Native components. Each screen is five files:

```
ios/Bridge/Native<Name>Module.swift         // props + events DSL
ios/Bridge/Native<Name>ExpoView.swift       // instantiates VM, hosts UIHostingController
ios/Screens/<Section>/<Name>ViewModel.swift // ObservableObject, colocated with ContentView
ios/Screens/<Section>/<Name>ContentView.swift // SwiftUI view + #Preview blocks
index.ts                                    // requireNativeViewManager + TS interface
```

ViewModels are _never_ defined inside ExpoView files — that is what lets
`modules/native-ui/PreviewApp/` compile screens for Xcode SwiftUI Previews without pulling in
`ExpoModulesCore` (which would crash the preview respawner). A migration helper exists; the
convention is enforced socially.

Screens are layered with `StyleSheet.absoluteFill` in tab pages; navigation state lives in React,
rendering is in SwiftUI.

### 3.5 Backend services

| Service            | Port | Stack                      | Owns                                                                                                                                |
| ------------------ | ---- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `address-registry` | 8082 | Express                    | Serves `deployed-contracts.json` (read-only).                                                                                       |
| `email-registry`   | 5010 | Express                    | `OidcKeyRegistry` maintenance via a change-gated **probe/commit** oracle (ULT-80) — an SDK-free Lambda probe (`src/probe/handler.ts`, ~5 min) OIDC-discovers each issuer's `jwks_uri` via `.well-known/openid-configuration` (validating the doc `issuer` + a per-issuer `jwks_uri` host allowlist; Google's is cross-origin `www.googleapis.com`), fetches+fingerprints the JWKS, and `ecs:RunTask`s the heavy commit task (`jwk-cron.ts`, operator role, PasswordFPC pays sync txs) **only when the key set changed** (or no committed fingerprint). The commit task acquires a per-`NETWORK_KEY` DynamoDB conditional-write lock at boot, applies add-fast/remove-safe per-issuer `set_issuer_jwks`, and runs on probe triggers plus a **daily** safety-net. Two DynamoDB tables hold the change-detection baseline: `…-jwk-committed` (committer-RW / probe-read-only: per-issuer committed jwk_id set + fingerprint + the lock) and `…-jwk-probe-state` (absence counters); on-chain is ground truth, Postgres `jwk_ids` is a debug mirror. Probe + commit emit `OIDC_PROBE_METRIC`/`OIDC_COMMIT_METRIC` log lines feeding the SNS + CloudWatch alarms (probe-liveness, commit-convergence, commit-failure, operator-key-age). Also Mailgun webhook + prices cache. Deployment name kept `email-registry`; the contract it maintains is `OidcKeyRegistry`. |
| `fees`             | 5040 | Express + @aztec/pxe + sdk | FPC deployment, fee-juice bridge, App-Attest approval issuance.                                                                     |
| `ens-gateway`      | 5030 | Express + Postgres         | CCIP-Read resolver, tag registry, App Attest attestation verification, SweepPoller. Can run TAG_RESOLVER_ONLY (skip stealth infra). |
| `bridge-relayer`   | 3457 | Express + Bun + Postgres   | Stealth deposit sweep (CREATE2 factory deploy + portal call), L2 claim, L1 withdraw.                                                |

The address-registry pattern decouples deploys from code: services read contract addresses at
startup from `ADDRESS_REGISTRY_URL`, not from hard-coded constants.

### 3.6 L1 contracts

`packages/l1-bridge/contracts/` (Solidity, Forge):

- `StealthDepositFactory.sol` — CREATE2 factory; salts derived from recipientHash/stealthTag.
- `StealthDeposit.sol` — single-shot constructor that sweeps + calls portal.
- `ObsidionTokenPortal.sol` — L1↔L2 token portal, builds Aztec L1→L2 messages with
  `recipientHash`-bound `contentHash`.
- `EnrollmentPortal.sol` — stores App Attest pubkeys.
- `ObsidionStealthResolver.sol` — ENSIP-10 wildcard resolver, EIP-3668 CCIP-Read.

Deployed via Forge scripts; addresses surface in `deployed-contracts.json` under `l1Addresses`.

### 3.7 Cross-package data flow examples

**Send tokens** — SwiftUI Confirm Send → RN bridge → `usePaymentFlow` hook in `wallet-mobile/src` →
`TokenService.sendToken` (sdk) → `ObsidionAccountEntrypoint.createTxExecutionRequest` (sdk) →
`authProvider.getSignature` (front-core + mobile platform adapter) → `proveTxWithProgress` (sdk)
emits via `provingProgress` → `node.sendTx` → `PendingTxStore` (front-core) → `TxLifecycleService`
(front-core) polls → `TransactionStorage` updates → `globalEventEmitter` → Activity tab re-renders.

**Create paylink** — Create-Paylink SwiftUI → `useCreatePaylink` → `PaylinkService.createPaylink`
(sdk) builds + deploys escrow contract → `paylinkEmail.methods.constructor` → `generatePaymentLink`
encodes the reconstruction payload inline via `encodePaylinkInline` (sdk) → returns the
self-contained URL (no server).

**L1 stealth deposit** — "Add Funds" SwiftUI → `DepositAddressService.getStealthAddress` →
ens-gateway `POST /deposit-address` → `DepositStorage.add` (front-core) → user sends ERC-20 →
ens-gateway `SweepPoller` detects balance → bridge-relayer `POST /sweep-stealth` →
`StealthDepositFactory.deploy` (L1) → `ObsidionTokenPortal.depositToAztec` (L1) → L1→L2 message →
`bridge.claim_private_stealth_direct` (L2) → `WithdrawalTrackingService` patches `DepositStorage` →
`BridgeActivityFeed` re-emits → SwiftUI Activity feed updates.

---

## 4. Testing and CI

### 4.1 Frameworks

- **TypeScript/JavaScript:** Vitest across every package. Coverage available via `--coverage`
  (`@vitest/coverage-v8`); no enforced global threshold today beyond the user-global rule.
- **Solidity:** Foundry / `forge test` in `packages/l1-bridge`.
- **Noir contracts:** Aztec TXE tests (`#[test]` + `TestEnvironment`) run in-process via
  `aztec test`; `oidc_key_registry/src/test.nr` covers the OidcKeyRegistry state machine
  (operator/guardian roles, JWK/aud add+remove, generation rotation, issuer scoping, pause). Not yet
  wired into CI.
- **Mobile E2E:** Maestro YAML flows (`packages/mobile/wallet-mobile/maestro/`) for iOS simulator;
  black-box, no source access needed. Not yet wired into CI.
- **PreviewApp:** SwiftUI `#Preview` blocks executed via Xcode (optionally driven from Claude Code
  via `xcrun mcpbridge`).

### 4.2 Test layout

| Package                | Tests live in                                                                                                                | Notes                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `core`                 | —                                                                                                                            | Library has no runtime; checked transitively + via core-isolation guard.           |
| `contracts`            | `ContractService` unit tests (Vitest); `oidc_key_registry/src/test.nr` TXE suite (`aztec test`)                              | Vitest requires `@obsidion/core` built; TXE tests run in-process, no sandbox.      |
| `sdk`                  | `packages/sdk/test/{alpha_account,paylink,token,email,identity,obsidion-wallet,pending,testnet,token,utils,xmtp,zkPassport}` | Sandbox + Postgres required.                                                       |
| `front-core`           | per-class unit tests                                                                                                         | Builds sdk first transitively.                                                     |
| `l1-bridge`            | `bridge.test.ts`, `integration.test.ts`, `stealth.test.ts` (Vitest) + `*.t.sol` (Forge)                                      | Mixed TS + Solidity.                                                               |
| `backend/*`            | per-service `vitest.config.ts`                                                                                               | `fees`, `ens-gateway`, `email-registry`, `bridge-relayer`.                         |
| `proving-progress`     | minimal unit tests                                                                                                           | EventEmitter only.                                                                 |
| `mobile/wallet-mobile` | Vitest unit + Maestro YAML                                                                                                   | E2E flows: `onboarding.yaml`, `faucet.yaml`, `send-token.yaml`, `browse-all.yaml`. |

The SDK tests are the heaviest suite: each subdir requires a sandbox on `localhost:8080` and
Postgres on the standard port. CI brings these up sequentially in `ci-sandbox.yml`.

### 4.3 GitHub Actions (`.github/workflows/`)

| Workflow                     | Triggers                                                                                         | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ci-core.yml`                | push, PR                                                                                         | Runs `scripts/verify-core-isolation.mjs` — walks compiled `dist/` and fails if `@obsidion/core` resolves into SDK/contracts/l1-bridge code. This is the structural guard on the layering rule.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `ci-bridge.yml`              | push, PR                                                                                         | `forge test -vvv` plus Vitest in `l1-bridge`. Caches `out/` and `cache/`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ci-app-attest-vk-drift.yml` | PR on app-attest-circuit / VK / artifact paths                                                   | Regenerates the circuit + VK and runs `git diff --exit-code` on `packages/core/src/constants/index.ts` and `packages/contracts/src/artifacts/target/app_attest_chain/app_attest_chain.json`. Catches the "fresh VK against stale bytecode" class of silent on-chain reverts in the FPC's recursive verifier. 30-min timeout because `Barretenberg.new({}).getVerificationKey` has wedged before.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `ci-paylink-freshness.yml`   | PR on paylink / paylink_note / zkJWT / registry / core-constants paths; daily schedule; dispatch | Static drift guard over the paylink recompile pipeline (no compile in CI). PR job runs **Check A** (`TOKEN_ADDRESS` in `paylink_note` == registry `assertedToken` testnet slot — the only address still baked into a paylink artifact; the OIDC registry address moved to a runtime-injected per-deposit arg and is not guarded here), **Check D** (`ZKJWT_VKEY_HASH` == plain-Poseidon2 hash of the committed zkJWT vk at `circuits/zkJWT/target/vk/vk` — the class-id-independent successor to the old baked-`VKEY_HASH` coverage, now that the vkey hash is a per-deposit note binding sourced from this constant), and **Check C** (class ids recomputed from locally built artifacts == `EXPECTED_PAYLINK_CLASS_IDS`; self-skips on the clean CI checkout since artifacts are gitignored). Scheduled job runs **Check B** (registry `assertedToken` == live oxide manifest `l2Token`; never blocks PRs). Remedy for A/C/D drift: `--recompilePaylinks`. |
| `ci-bb-rn.yml`               | bb-rn.js / foundation paths                                                                      | macos-15. Asserts all 8 crypto fixture categories committed and version-coherent with `@aztec/bb.js`; resolves `BARRETENBERG_VERSION` from `Nargo.toml`; builds bb-rn.js TS + Rust slice for sim-arm64; boots iPhone simulator dynamically; runs `bbrntester.app`; scrapes `[BBRN_TESTER]` markers via os_log + console-pty; waits up to 25min for `ALL_TESTS_DONE`. This is the **cross-impl crypto parity gate** between TS/WASM and iOS Rust.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `ci-backend.yml`             | push, PR                                                                                         | Matrix; currently `address-registry` only (others commented).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ci-postgres.yml`            | push, PR                                                                                         | Two jobs: `ens-gateway` (starts Anvil, runs vitest) and `email-registry` (vitest).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ci-sandbox.yml`             | push, PR                                                                                         | Sequential: `build-contracts` (cached) → `contracts-unit` → `sdk-tests` (with sandbox + Postgres; sub-tests: alpha_account, email registries, identity, token, paylink variants) → `fees` → `bridge-relayer` → `front-core`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ci-mobile.yml`              | push, PR                                                                                         | Builds `@obsidion/core`, runs Vitest in `wallet-mobile`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Deployment workflows (`deploy-*.yml`) sit outside this gate table; one to note for the OIDC oracle: `deploy-lambdas-staging.yml` (`workflow_dispatch`) builds + rolls the SDK-free Lambda zips via esbuild (`iac/scripts/build-lambdas.sh`), and now covers the `jwk-probe` zip alongside `mailgun-deliver`.

### 4.4 Cross-impl parity

The only parity gate currently shipping is `ci-bb-rn.yml`, which checks that crypto primitives
produce identical bytes across:

1. `@aztec/bb.js` (WASM, TS),
2. native Rust on bb-rn.js,
3. the iPhone simulator (linked against the same Rust slice + Barretenberg C++).

Fixtures live in `packages/mobile/bb-rn-tester/fixtures/`, are version-stamped with `@aztec/bb.js`,
and the workflow refuses to run if the stamp drifts from the consumer's package.json.

### 4.5 Quality gates summary

- Type checks at every `pnpm build` (`tsc -b` / `tsc --noEmit`).
- Core isolation gate (`ci-core.yml`).
- App-Attest VK drift gate (`ci-app-attest-vk-drift.yml`).
- Paylink freshness gate (`ci-paylink-freshness.yml`) — token address, zkJWT vkey hash, and class-id
  drift.
- bb-rn crypto parity gate (`ci-bb-rn.yml`).
- Sandbox integration runs (`ci-sandbox.yml`).
- Solidity test gate (`ci-bridge.yml`).
- No enforced coverage threshold in CI today.

---

## 5. IaC and Release Management

### 5.1 What is not here

The repo has **no Terraform, Pulumi, Helm, Kubernetes manifests, Dockerfiles, fly.toml, render.yaml,
or eas.json**. There is no Fastlane setup and no `.tool-versions`. There is no documented TestFlight
pipeline. Deployment of backend services is left to the operator.

### 5.2 Contract deployment

`packages/backend/scripts/deploy.ts` is the unified deployer. Driven by `pnpm run:deploy:testnet`
(and sandbox/mainnet equivalents).

Capabilities:

- `--includes` / `--excludes` — pick specific contracts (sponsorFPC, obsidionFPC, emailRegistry,
  paylink\*, obsidionTokenBridge, obsidionAccountAlpha, USDC, EURC, …).
- `--tokens` — deploy a specific token list.
- `--force` — redeploy even if a current address exists.
- `--registryPath` — override the registry JSON location.
- `--recompilePaylinks` — offline recompile only, no on-chain txs.

Env: `ADMIN_SECRET_KEY`, `GOOGLE_CLIENT_ID`, `BACKEND_URL`, `L1_RPC_URL_TESTNET`.

### 5.3 The address-registry pattern

`packages/backend/address-registry/deployed-contracts.json` is the single source of truth for
contract addresses. Schema (per version key, e.g. `"0.1.0"`):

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

`artifactHash` is a determinism check — the compiled artifact has to hash to the same value the
registry recorded, or the deployer refuses. Backend services read from `address-registry:8082` on
boot and resolve contracts by network + name.

### 5.4 Mobile release

- **Expo app config:** `packages/mobile/wallet-mobile/app.json`. Bundle ID `xyz.obsidion.mobile`. No
  `eas.json` present.
- **CRS files:** `bn254.local` and `grumpkin.local` (~71MB) are downloaded via `pnpm build:crs`
  (which calls `scripts/download-crs.sh`, itself driven by a Rust binary). They must be added to the
  Xcode project under Build Phases → Copy Bundle Resources for the app to find them at runtime.
- **Build outputs:** native Rust slices and the JSI modules produce XCFrameworks consumed via
  CocoaPods.
- **Release defenses:** the app refuses to run with `IS_TEST_ACCOUNT=true` in a release
  configuration.

### 5.5 Version pinning and bumps

The Aztec SDK version is the centralized pinned value: every package references it, and `Nargo.toml`
for every Noir contract pins the same tag.

`pnpm bump` (in root `package.json`):

```
pnpm update-versions && pnpm install && pnpm build-contracts
```

- `pnpm update-versions` runs `scripts/update_versions.sh --oldVersion vX --newVersion vY`, which
  sed-rewrites:
  - every `Nargo.toml` `tag = 'aztec-packages-vX'` → vY,
  - every `package.json` `"@aztec/*": "X"` → vY,
  - skipping `packages/mobile/*` (mobile is bumped separately because of the forks).
- `pnpm install` re-locks.
- `pnpm build-contracts` recompiles all Noir + regenerates artifacts + re-runs codegen so TS
  bindings match.

`AZTEC_VERSION` is also pinned as an env var in each CI workflow that needs the Aztec CLI installed
(`ci-sandbox.yml`, `ci-postgres.yml`, `ci-app-attest-vk-drift.yml`, `ci-bb-rn.yml`).

### 5.6 Local end-to-end

`packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh` brings up all five backends pointed
at testnet for in-emulator development. The sandbox path is `aztec start --local-network`; readiness
is verified with a `node_getNodeInfo` JSON-RPC call to `localhost:8080`.

`scripts/nuke-and-rebuild.sh` is the documented escape hatch when the build chain (core → contracts
→ l1-bridge → sdk → backend) drifts out of sync.

---

## Appendix — Glossary

- **PXE** — Aztec's Private Execution Environment. Runs on-device on mobile.
- **CRS** — Cryptographic Reference String. BN254 + Grumpkin trusted-setup bundles required for
  Barretenberg.
- **JSI** — React Native's JavaScript Interface; native code reachable without serialization.
- **CCIP-Read (EIP-3668)** — Off-chain lookup via a contract-revert protocol; used here for ENS
  stealth-address resolution.
- **ENSIP-10** — Wildcard ENS resolution.
- **FPC** — Fee Payment Contract (Aztec native concept).
- **`tpk_m`, `tsk_m`** — Master tagging public/secret key; tagging is used for note discovery and is
  the least sensitive of the four derived keys.
- **`ovsk_m`** — Master outgoing-viewing secret key; reveals sent notes if leaked.
- **App Attest** — Apple's device-identity attestation (P-256, Secure Enclave-bound).
- **Authwit** — Aztec authorization-witness; here, the per-tx authorization consumed by
  `entrypoint_with_intent`.
