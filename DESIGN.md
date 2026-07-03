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
- **Not Android-complete.** iOS (15.1+, ARM64) is the primary, shippable runtime. An Android port exists (arm64-v8a native modules, full Jetpack Compose UI — §3.4) but is debug/emulator-verified only: the Android attestation path (Play Integrity + hardware Key Attestation, §2.2.2) is implemented but unverified on real hardware — it needs a Play Console cloud project number + token-decryption keys, and emulators fail both Play Integrity and hardware attestation (fee sponsorship falls back to SponsorFPC there) — and x86_64 ABIs + release hardening are pending.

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
| `packages/mobile/wallet-mobile`  | Nested pnpm workspace. React Native + Expo + native screens (SwiftUI on iOS, Compose on Android) + JSI Rust prover/simulator + on-device SQLite PXE store.   |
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

Two platform flavors of the enrollment proof, both exposing the same 4 public outputs
`(grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash)` so the FPC entrypoint is platform-agnostic — a platform is enabled by trusting its circuit vkey hash + attestation-root hash on the contract:

- **iOS (`app_attest_chain`)** — Apple App Attest: fixed P-384 root → intermediate → credential chain, nonce binds `client_data` (carrying the Grumpkin + tagging pubkeys) into the credential cert. Fully client-side; no backend involvement at all.
- **Android (`app_attest_chain_android`)** — hardware Key Attestation + Play Integrity: the circuit proves the AndroidKeyStore attestation chain from the Google Hardware Attestation Root (RSA-4096) to the P-256 credential cert (incl. the attestation-extension app id), plus a separate P-256 signature by the credential key over the same `client_data`. The Play Integrity token is NOT proven in-circuit: enrollment posts it (plus the cert chain) to the fees service (`POST /attestation/android/verify-token`), which decrypts it locally, verifies Google's ES256 signature, enforces verdicts (`PLAY_RECOGNIZED`, `MEETS_DEVICE_INTEGRITY`/`MEETS_STRONG_INTEGRITY`), checks the nonce binding `SHA256(clientDataHash ‖ hardware_sig)`, pins the chain to the published Google roots, and rejects chains containing certificates on Google's attestation revocation list (`android.googleapis.com/attestation/status`). This server check is an enrollment gate only — on-chain trust rests entirely on the ZK proof; the fees service can refuse Android enrollment but cannot forge anything. Device side is the Kotlin `AppAttest` Expo module (same JS interface as the Swift one): EC P-256 key in StrongBox/TEE with key attestation, `SHA256withECDSA` over the Poseidon2-packed `client_data` hash, classic `IntegrityTokenRequest` with the binding nonce.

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
3. Generates a self-contained sharable URL: `https://claim.zk.money/#<base64url-cbor>` (host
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

**Refunds:** the constructor takes `from_claimable` and `until_claimable` timestamps. If the
recipient never claims, the depositor can claim back. Refund is depositor-only and rebuilds the
paylink key material from `secret` plus the **tagging secret** the depositor stored at create time
(`createPaylinkContract` returns the tagging secret to the depositor; it is never placed in the
share link), so the reconstructed address matches the deposit's and the spend carries the real
master tagging secret key. A claimant instead reconstructs the address from `secret` + the
`taggingPublicKey` carried in the link and never needs the tagging secret. On mobile the depositor's
tagging secret is persisted on the stored paylink row (`PaylinkTransaction.taggingSecret`) so a
refund works across sessions.

**Email commitment migration:** zkJWT email claims now hash bounded strings by packing bytes into
31-byte little-endian field chunks and hashing the fixed max chunk count for each claim (`iss`: 2,
`sub`/`email`: 3, `aud`: 5). Bytes at or beyond the actual JWT claim length are ignored while
packing. This deliberately changes `pre_email_hash`, `sub_hash`, `email_hash`, `aud_hash`, and
`h_iss`, so old email paylinks, zkJWT proof caches, registry `sub_hash` mappings, and allowlist
entries must be reseeded rather than migrated in place.

**OIDC key registry (`OidcKeyRegistry`, ULT-79):** the email flavor's zkJWT proof is verified
against an on-chain registry of trusted Apple/Google JWKS. The zkJWT circuit emits the issuer hash
`h_iss` (7th public input, packed identically to the registry's `processIssuer`), and keys are
scoped per issuer behind a monotonic generation counter — validity is
`jwks_allowlist[poseidon2(h_iss, gen, jwk_id)]` at the issuer's current `gen`. Rotation is one
atomic `set_issuer_jwks(h_iss, [jwk_id; MAX_KEYS_PER_ISSUER=10], count)` call that bumps the
generation and rewrites the whole current set; invalidating an issuer is bumping the generation with
no writes (O(1)). The generation lives on-chain only and is never a proof input, so a routine
re-sync that re-lists the same keys keeps already-issued proofs valid. Two roles: a hot **operator**
(the backend JWK cron) rotates keys/auds; a cold **guardian** can invalidate issuers, pause claims,
and rotate the operator, but cannot write keys. `PaylinkEmail` binds the registry address + zkJWT
`vkey_hash` at deposit and reads them at claim. (The contract is `OidcKeyRegistry`; the backend
service that maintains it keeps the deployment name `email-registry` — see §3.5.)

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
| email/OIDC registry       | Email proof events, allowed issuers/clients/keys               | Censor JWK/AUD refresh → email paylinks become unclaimable            | Forge JWTs (Google/Apple sign them).                                            |
| bridge-relayer            | Deposit/withdraw patterns                                      | Delay, censor, front-run                                              | Steal: any tampered hash fails consume on L2; users can self-serve sweep/claim. |
| fees (App-Attest backend) | Device approval requests                                       | Forge approvals up to 20/day on-chain cap                             | Drain FPC beyond contract limits; bypass nullifier replay.                      |
| ObsidionFPC operator      | FPC accounting                                                 | Pause sponsorship, rotate trusted roots/vkeys                         | Forge UltraHonk proofs.                                                         |
| Apple (App Attest root)   | Device attestations                                            | Forge device identity (catastrophic)                                  | Forge Schnorr backend sigs.                                                     |
| Google (Key Attestation root + Play Integrity) | Android device attestations                | Forge Android device identity (catastrophic, same class as Apple)     | Forge Schnorr sigs.                                                             |
| fees (Play Integrity verifier) | Android enrollment attestations (encrypted token + cert chain) | Refuse/censor Android enrollment (device falls back)             | Forge on-chain trust — sponsorship trust is the ZK proof, not this check.       |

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

**Android (2026-07):** the workspace also builds for Android (arm64-v8a). Every JSI fork gained a portable `cpp/` binding layer (std::thread replacing GCD) plus an `android/` Gradle+CMake module — `bb-rn.js` via its Nitro spec (`{ ios: 'c++', android: 'c++' }`, shared `cpp/HybridBBRN.{hpp,cpp}`), `acvm_rn_js`/`noirc_abi_rn` via fbjni `CallInvokerHolder` JNI adapters (`com.acvmrn` / `com.noircabirn`) — with the Rust static libs cross-compiled by cargo-ndk (`Scripts/build-android.sh` per package). Linking Barretenberg needed a compat layer: aztec's prebuilt `barretenberg-static-arm64-android.tar.gz` is zig-built against LLVM libc++ (`std::__1`) and link-incompatible with the NDK's `std::__ndk1` libc++, so bb-rn.js links zig-built static libc++/libc++abi archives staged in `native/Android/libs/<abi>/` (its `build-android.sh` assumes they are already staged; rebuilding them requires zig), plus `bionic-compat.c` shims for glibc/musl symbols bionic lacks (`__errno_location`, `__ctype_b_loc`/`__ctype_tolower_loc`, `__res_init`, `aligned_alloc`, `bcmp`, `getrandom`, `strtod_l`/`strtof_l`) and a `libcxx-compat-thunks.S` mangling alias; the zig-namespaced libc++ coexists with the app's `c++_shared`. CRS files ship as APK assets and are copied into the app files dir on first use (`resolveBundledCrsPath` in bb-rn.js's CRS loader). The UI is fully ported to Jetpack Compose (§3.4.2) and `react-native-keys` has a complete AndroidKeyStore implementation (§3.4.1). Device attestation is the Kotlin `AppAttestModule` (`modules/native-ui/android/.../bridge/`), registered under the same `"AppAttest"` name and JS interface as the Swift module, implementing the Play Integrity + Key Attestation flavor of ObsidionFPC sponsorship (§2.2.2); it needs a real Play Console cloud project number in the app manifest (currently a placeholder `0`) and fails on emulators, where sponsorship falls back to SponsorFPC. Status: dev-client debug builds verified on an arm64 emulator; x86_64 ABIs and release hardening pending. Build: JDK 17 + `ANDROID_HOME` + NDK 27.1.12297006, `cd packages/mobile/wallet-mobile/android && ./gradlew :app:assembleDebug`.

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

In test mode the auth service is `TestAlphaAuthService` + `TestModeAsyncStorageMasterKeyVault` (plain AsyncStorage, ECDSA K256). In production it's `MobileAlphaAuthService` → `SecureKeys.*` JSI bindings → iOS Keychain (Face-ID-gated). The `@obsidion/react-native-keys` module also ships an Android implementation with the identical `__secureKeys` JSI surface (blocking `install()` on `NativeModules.SecureKeys`, fbjni → Kotlin `com.obsidionkeys.SecureKeysBridge`): secrets are AES-GCM-encrypted with a non-exportable AndroidKeyStore key (StrongBox when available) into SharedPreferences, MSK reads are gated by `BiometricPrompt`, signing keys map to AndroidKeyStore EC P-256 with low-S-normalized ECDSA, and the passkey identity map is local-only (Android has no iCloud-Keychain sync equivalent) — this is the production auth path for the Android port (§3.4 Android paragraph above).

`PXEInitializer` warms the master-secret cache eagerly: right after the auth-service singleton is constructed (and after the cross-mode test-residue guard) it fires a fire-and-forget `authService.getSecretKey()`, gated on `AccountStorage.hasAccount()`. Reading the `.biometryAny`-protected MSK Keychain slot is what triggers Face ID, so warming it here surfaces the unlock prompt at the **start** of the loading screen — concurrently with the slow `createStore` / `initializePXE` work — instead of lazily in `useAccount` (`getAccountContract` → `getSecretKey`) *after* PXE init resolves, which previously made the prompt appear near the end of boot. The warm-up is correctness-safe because `MobileAlphaAuthService.get()` is the same process-wide singleton `useAuthenticator` later hands to `useAccount`, and `getSecretKey()` caches the MSK plus de-dups in-flight reads — so the later `useAccount` read (and any encrypted-store consumer that races it) collapses onto the one Keychain round-trip and never re-prompts. It is called on the singleton directly (never via the `useAuthenticator` React hook) to preserve the FIX-CRIT1 auth↔wallet↔PXE boot-deadlock guard, gated on `hasAccount()` so a fresh-install / onboarding device never prompts, and on Face ID cancel `getSecretKey()` resolves `undefined` (it does not throw) leaving the cache cold so `useAccount`'s existing `retryUnlock` path re-prompts unchanged.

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

**Android (Jetpack Compose):** every bridged screen also has a Compose port under `modules/native-ui/android/` mirroring the same pattern — Module + ExpoView (a `ComposeExpoView` host) per file in `bridge/`, ViewModel (StateFlow) + Composables under `screens/<section>/` — on top of Compose theme tokens (`AppTheme.kt`/`Typography.kt`, Sen/Inter variable fonts in `res/font`), a ~50-icon `IconShapes.kt`, and ~40 shared components. 43 modules are registered in `expo-module.config.json` `android.modules` (including an accelerometer-based `NativeShakeModule`), and `index.ts` resolves each view per-platform through an `ANDROID_READY` set. QR scanning uses CameraX + ML Kit, QR generation zxing, animations lottie-compose; raster assets are copied to `res/drawable-xxhdpi` (SVG-only imagesets carry TODO placeholders).

The bottom tab bar is Expo `expo-router` **`NativeTabs`** (the native iOS tab bar — the liquid-glass pill renders natively on iOS 26+) showing three tabs that each navigate to a real screen: **Home** (`index`), **Send** (`payments`, the existing "New payment" landing), and **Receive** (`receive`, the new "Receive money" page). This replaced an earlier custom SwiftUI glass-pill overlay (`NativeTabBarView` → `TabBarContentView`/`TabBarShell`, mounted over a JS `Tabs` navigator with `tabBar={() => null}`) once Send and Receive became real pages instead of modal launchers — the custom bar existed only to backport the iOS-26 look and to support modal-launching tabs, both now moot. On Android the same `NativeTabs` layout renders react-native-screens' Material `BottomNavigationView` — deliberately simpler than the iOS glass bar, no liquid-glass port attempted: `app/(tabs)/_layout.tsx` spreads Android-gated props (dark `#181818` background, white icon/label tints over the same PNG glyphs — Android tints via a `ColorStateList`, so the iOS-only `selected` icon source is simply unused — a translucent-white active-indicator pill echoing the iOS glass pill, a subtle white ripple, `labelVisibilityMode="labeled"`) so the bar sits on the app's dark palette instead of Material's light theme defaults; the earlier Compose port of the custom bar (`TabBarShell`/`TabBarContentView` under `modules/native-ui/android/`) is dead code retained in lockstep with its SwiftUI counterpart (see below). `NativeTabs` cannot host a hidden-but-navigable tab (a `hidden` trigger throws on navigation), so **Activity, Profile, and Settings are promoted out of the `(tabs)` group into the root `app/_layout.tsx` Stack** — they're pushed *over* the tabs (reached from the Home header: avatar → Profile, history → Activity, bell → Notifications), and `UserProfileProvider` / `BottomSheetProvider` were lifted to the root layout so those screens can still read them. Profile gained a nav-bar back chevron (a new native `onBack` event → `router.back()`) now that it no longer relies on the overlay bar to exit; Activity's back was rewired from a tab-relative `navigation.navigate("index")` to `router.back()`. The unfunded Home leads with a "Get your first funds in / Receive funds" card (frame 1) that navigates to the Receive page; the funded Home shows the transactions list. The Send and Receive pages are one shared React screen, **`PaymentLandingScreen`** (`src/components/`), parameterised by a `variant: "send" | "receive"` prop threaded into `NewPaymentContentView` (a new native `variant` prop): the contact picker — search + recent contacts + "view all contacts" (`NativeContactsView`) + tap → `NativeContactDetailView` chat — is identical, and the variant only switches the title ("Send money" vs "Receive money") and the bottom section. Receive shows an "Other ways to receive money" pair (each icon in a 48pt purple→cyan gradient circle): "From an Ethereum address" → the onchain (stealth) deposit flow, and "Via payment link" → the **Receive-money-via-link flow** (below — a requester-side payment-link surface, NOT the send-side escrow paylink); Send (frame 7304-7588) mirrors it with an "Other ways to send" pair in the same gradient-circle chrome — "Via payment link" → the redesigned **Send-money-via-link** escrow flow directly (the create form, §3.4 send-paylink paragraph below) and "To an Ethereum address" (the `icon-wallet-line` glyph) → the L2→L1 withdraw flow directly (the recipient picker, §3.4 withdraw paragraph below) — having dropped the legacy "Claim payment link" card and the "Coming soon" (Bank transfer / Pay to email) section; the search placeholder is "Search @tag" in both variants. Across the receive flow contacts share one identity treatment: a per-tag colored gradient initial avatar (`AvatarPalette`, a Swift mirror of `avatarColorsForTag` so a contact's colour matches across surfaces), the bold `@handle`, and a muted `.zk.money` / `zk.money` line (headers split the full `@<tag>.zk.money` the way `HomeTopBar` splits the user's own handle). This drives the contact rows (`ContactRowView`, shared by Receive recents + the Contacts list), the contact-detail and request-amount headers, and the "Request from" identity cards. The Contacts list adds a top-right purple→cyan gradient QR-code button (the exact Figma `icon-qr-code-line` glyph, `onShowMyCode`), uses the placeholder "Search @tag", and the recents link reads "View all contacts". Both amount screens (`NativeContactAmountFlowView`) are now the same single glass card — a pill over a signless amount ("$0" muted → typed value white) under the stacked contact header: `FlowMode='request'` shows a mirrored "Request" pill (frames 7458-2881/2991), and `'send'` shows a non-mirrored "Send ↗" pill (frames 7458-5577/5629/5701) with a `Balance: $X` / `MAX` row above the card and a pink amount + "You don't have enough balance." helper when the amount exceeds the balance (the CTA stays an active gradient per Figma but tapping it no-ops while overspent). The CTAs read "Request money" / "Send money". On both screens the bottom action tray (the CTA + quick-fill chips) rides a rounded-top solid panel (`AppTheme.background`, top corners only) that is shown only while the amount field is focused — it rises from the keyboard; when the field is unfocused the panel fades out and the CTA floats on the screen with no surface behind it. The chips are flat (non-glass) pills, and the amount keeps the same 50pt size whether or not the field is focused (the focused `TextField` drops `minimumScaleFactor` so it no longer shrinks below the unfocused `Text`). The legacy Receive-options sheet (`NativeAddFundsSheet`) and the now-unused custom `NativeTabBarView` are retained as transitional/dead code pending a cleanup pass — the sheet still backs the Home "Deposit" quick-action, and `TabBarShell`/`TabBarContentView` are still referenced by several screens' `#Preview` blocks. The request-funds chain reuses the Payments-route surfaces (`NativeContactsView` → `NativeContactDetailView` chat → `NativeContactAmountFlowView` request, `FlowMode='request'`). Both confirm sheets (`ContactConfirmationSheet`) now share one layout (frames 7458-3118 request / 7458-5857 send: a circular back-chevron pinned leading + a centered "Confirm request" / "Confirm details" title + a "Request from" / "Send to" `@tag.zk.money` row wrapped in a purple→cyan gradient border + a Date/Fees/Estimated-time/[divider]/Amount table + a "Confirm & request" / "Confirm & send" CTA), via the shared `sheetHeader` / `confirmBody` / `recipientCardBackground` — the old send From/To party-card layout (and its centered "Transaction confirmation" header) is gone. The modal is a floating custom overlay (a `sheetSurface` card with 24pt corners over a dimmed scrim — the onboarding look) drawn in `ContactAmountFlowContentView`, NOT a system `.sheet` (see the sheet-chrome paragraph below for why iOS 26 forces this). Because a custom overlay has no built-in swipe-to-dismiss, the card re-implements it: a downward drag follows the finger (the scrim lightens as it moves) and dismisses past a distance/velocity threshold, else springs back — gated to the confirm step so a drag can't tear the modal off mid-proving. Amounts render signless and decimal-trimmed ("$10", not "$10.00"). Tapping "Confirm & request" opens a 5-second undo window (frame 10: a gradient "Cancel (Ns)" button) before the request is persisted: on timeout `usePaymentFlow` calls `addOutgoingRequest` and returns to the chat (no success screen — the "Requested" bubble appears, frame 11); cancelling within the window aborts with nothing persisted and returns to the confirm step. The window is requester-side/local only (delivery to the requestee is still deferred). Tapping the resulting "Requested" chat bubble opens the request-detail sheet (frame 7458-4898, the `ContactChatDetailSheet` `.outgoingRequest` variant): a "Requested" pill + the signless amount + a "Request from @tag.zk.money" card with a purple→cyan gradient border + a Date / Fees / Transaction ID / Status (Pending, gold dot) card + a "Cancel request" destructive action. The four request/transfer detail variants (`.outgoingRequest`, `.receivedTransfer`, `.sentTransfer`, `.declined`) now share one unified body — the large in-sheet avatar was dropped in favour of a gradient-bordered identity card (labelled "Request from" / "Receive from" / "Send to"), and the Transaction ID row (with an external-link icon) is shown across all of them. The chat renders the request lifecycle (frame 13): an outgoing request is a purple→cyan gradient "Requested" bubble while `pending`, becomes a "Received" bubble when `fulfilled` (the contact paid → the requester received the funds, mapped to `received-confirmed`) or a strikethrough "Declined" bubble (a red "✕ Declined" pill) when `declined` (the `declinedRequest` role). These terminal states are driven by the local `RequestStorage` status; since delivery/payment is deferred, nothing transitions a request out of `pending` yet, so the Received/Declined renderings are dormant until that flow ships. The declined bubble is now tappable and opens a declined-detail sheet (frame 7579-5675, the new `.declined` variant: a red-tinted "Requested" pill + strikethrough amount + the "Request from" card + Date / Fees / Transaction ID / Status (red "✕ Declined", an X glyph rather than a status dot) + a "See all N transactions" footer). Tapping a "Received" bubble opens the received-transfer detail (frame 7458-5954, the `ContactChatDetailSheet` `.receivedTransfer` variant — onchain deposits keep the legacy From/To layout via `.transfer`): "Received" pill + the signless amount + the gradient-bordered "Request from" card + a Date / Fees / Transaction ID / Status (Completed, green dot) card + a "See all N transactions" footer that navigates to Activity (the `onSeeAllTransactions` bridge event).

The **transaction list** — the Home recent-activity card (`HomeTransactionsCard`) and the full-screen `ActivityView`, both rendering one shared `ActivityListRow` — was redesigned to the Figma (7645-4203 Home Transactions / 7645-4792 Home Pending / 7649-5548 Activity); this milestone is **visual-only**, wiring the transaction kinds that exist today (sent / received / paylink-send / deposit / withdraw) while building the row + Pending structure so money requests slot in later (delivery is still deferred — requests live only in the per-contact chat, §2.3, not yet aggregated into the feed). The per-row **kind chip** (the old `TransactionKindChip` "Received / You sent / Deposit / Withdrawal" capsule under the amount) was dropped: direction is now conveyed by amount colour alone (sign-driven — incoming `+` is `accentGreen`, outgoing `−` is `primaryText`, so the colour stays correct for every kind incl. requests) plus the avatar, and replaced by a **trailing status badge** rendered only on unsettled / actionable rows — a subtle `colour@3%` pill with the Figma clock glyph (`ClockIconShape`): gold (`accentGold`) for a money request's "Owes you" / "You owe", orange (`#EE9B4E`) for a generic "Pending", and text-only `accentPink` "Failed" / grey "Cancelled" / "Replaced" for terminal non-success states. The row's secondary line is now **always the timestamp** (the old phase-indicator subline folded into the badge). Avatars gained two **brand-gradient glyph** variants (`HomeTransactionAvatar.linkGlyph` / `.walletGlyph`, decoded from new `"linkGlyph"` / `"walletGlyph"` DTO avatar types): paylink rows render the `ChainLinkIconShape`, bridge deposit / withdraw rows the `icon-wallet-line` glyph (white in the purple→cyan circle), replacing the prior contact-letter / blank-gradient avatars — and a deposit's counterparty is now the linked wallet name (e.g. "Rainbow", falling back to "Stealth deposit"). Paylink rows are titled **"Sent via link" / "Received via link" / "Refunded via link"** (create / claim / refund — replacing the old "Paylink (flavor)" labels, per Figma 7693-7508), and a created-but-unclaimed paylink carries the orange **"Pending"** badge (and is included under the Pending tab / filter) until it is claimed or refunded. Every row now shows a **signed fiat** amount (`transformTransactions` formats receives as `+$…` too, falling back to a 1:1 USD rate when `tx.token.price` is unset, the same assumption the bridge rows make); a received row with no resolvable sender is labelled **"Private Money"** (a new `resolveReceiveCounterparty`) with a matching letter avatar rather than a bare address, and a received row whose sender is the **zero address** (a token mint) is labelled **"Faucet"** with its own letter avatar — a zero-address guard at the head of `resolveReceiveCounterparty` (and the parallel `displayFrom` in `TransferReceiveNotificationProducer`) catches both the 64-hex Aztec zero and the 40-hex Ethereum-style zero via the shared `isZeroAddress` helper (`@obsidion/front-core`), so a mint never surfaces as `0x000…` on the row, in the tx-detail sheet (which passes the row's `counterparty` through), or in the receive notification. The `ActivityView` filter chips were reduced from five to the Figma's three — **Received / Sent / Pending** — with deposits folding into Received and withdrawals into Sent. The Home card's **"Pending" tab** was broadened from bridge-deposits-only to **all unsettled items** (pending P2P transfers from the merged feed plus the live in-flight deposits / withdrawals; request / paylink-awaiting-claim rows slot in once wired) and keeps its count badge. The two Home tabs are **mutually exclusive**: a pure helper `splitHomeTransactions(merged, inFlightDeposits, inFlightWithdrawals)` (in `app/activity.tsx`) partitions the merged feed so the **"Transactions"** tab shows **settled rows only** (capped to the most-recent few via a `settledLimit` arg, default 5) — it excludes any merged row whose `id` appears in the pending list (pending transfers and in-flight bridge rows share their `id` with the merged feed), fixing an earlier double-show where a pending tx appeared under both tabs; during the in-flight transformer's ~1.5s terminal-flash window a just-completed bridge row stays under Pending only and reappears under Transactions once the flash lapses. A funded user with no settled history yet (e.g. only an in-flight deposit) now sees a "No transactions yet" empty state on the Transactions tab rather than a blank list. The inline two-button action row (`Cancel` + `Remind` / `Send` / `Share`, styled per Figma) is dormant until the request feature populates row `actions`. The per-transaction **detail sheet is unchanged** this round (it keeps its own kind-driven status pill — see the sheet-chrome paragraph below).

The Receive page's "From an Ethereum address" card opens a dedicated **Receive-from-an-Ethereum-address flow** — a redesign + re-ordering of the existing onchain stealth-deposit flow that reuses its real backend wholesale (`useWalletConnect` → Reown AppKit / Coinbase MWP / viem / EIP-681, `generateDepositAddress`'s fresh CREATE2 stealth address + ENS-gateway registration, and `DepositRecord` / `DepositTrackingService` phase tracking) while re-drawing the screens to match Figma. It is **additive** (product decision, 2026-06-18): the new screens are wired only to this Receive entry, and the legacy deposit flow (`useDepositFlow` on Home — `NativeConnectWallet` / `NativeWalletDetail` / `NativeManualTransfer`, reached from the Home "Deposit" quick-action and the Home `useDepositFlow` wallet-thread "Deposit again" CTA) is left intact, so the two eth-deposit UXs coexist until a later unification. The first screen, **`NativeReceiveEthAddress`** (frame 7406-7052), inverts the old ordering so the one-time-address screen is the entry and the wallet picker becomes a card on it (not the entry): a purple→cyan "Privacy by default" gradient card (a bundled shield-eye illustration + "this address can't be linked to your @tag"), a card showing the fresh one-time stealth address (truncated `0x…(…)…`) with Token (USDC) + Network (Ethereum (ERC20)) rows, a glass **Share** + gradient **Copy** pair, an "or" divider, a "Connect your mobile wallet" card (→ the wallet picker), and an "Additional information" section. The three one-time-address warnings (Risk of loss / changes every time / keep single use) live in one reusable `OneTimeAddressInfoCard` shared between this section and the first-tap warning sheet (frame 7458-8078, `OneTimeAddressWarningSheet`). That warning sheet — an alert glyph + "This is a unique one-time address" + the shared info card + a "Got it!" CTA, presented through the homogeneous `floatingSheet` chrome — is gated natively inside the screen: the first Copy/Share/Connect tap opens it (once per screen session) and the originally-tapped action proceeds on "Got it!" (the seen-once flag is in-memory, not yet persisted across launches). There is **no 5-second undo window** in this flow (a second product decision): an L1 transfer signed in the external wallet broadcasts immediately and can't be aborted, so "Confirm & Send" hands off to the wallet at once — frame 7585-11244 (Cancel 5s) and the in-progress "Cancel transaction" affordance are dropped, while the received-transfer detail still shows an in-progress (gold spinner) → completed (green) status. The wallet picker (frame 7522-5521) is a dedicated `NativeReceiveWalletPicker` — it reuses the shared `WalletItem` model + the real WalletConnect / EIP-681 connect backend, but renders gold "Recent" badges, lists WalletConnect as a normal row, and drops the "Transfer manually" button, so the legacy deposit-flow `NativeConnectWallet` picker stays untouched. The amount-entry screen (frames 7585-11042/11092) is a dedicated `NativeReceiveEthAmount` — it reuses the deposit flow's `AmountChipRow` + balance parsing from `WalletDetail` but with the Figma receive layout: a connected-wallet nav header ("Rainbow" + truncated address + a gradient wallet badge), a Balance/MAX row, a small "Receive" `LiquidGlassPill` over a signless amount (`$` white, digits dimmed at zero), the Token/Network card, and a "Send money" CTA + flat quick-amount chips. Amount entry uses the iOS **decimal-pad keyboard** (the `TextField` + `@FocusState` focused/unfocused overlay shared with the L2 `ContactAmountFlow` send screen) instead of the custom `NumpadView`, so the two amount surfaces read identically; the CTA + chips ride a rounded-top `AppTheme.background` panel that rises with the keyboard and fades when it is dismissed. The Confirm-details sheet (frame 7585-11142) is `ReceiveConfirmSheet`, presented inline on the amount module via `floatingSheet`: a back-chevron + centered "Confirm details" header, a purple→cyan-bordered "Receive from `<addr>`" row, a Date/Fees/Estimated-time/[divider]/Amount table, the Token/Network card, and a "Confirm & Send" CTA that hands off to the external wallet immediately (no 5s window). The received-transfer detail (frames 7585-11350/11455) is a dedicated `ReceiveDetailSheet` (hosted by `NativeReceiveDetail` as a scrim + bottom-anchored card): a "Received" pill + the amount + the "Receive from `<addr>`" card + a Date/Fees/Estimated-time/[divider]/Status row + the Token/Network card. The Status shows an in-progress gold spinner with a remaining-time string, resolving to a green "Completed" — or a red "Failed" on a `failed`/`expired` deposit (a recoverable `stalled` stays pending) — driven by the deposit `DepositRecord.phase`; per the skip-5s decision there is no "Cancel transaction" button. The flow is wired by `useReceiveFromEth` (an additive sibling of `useDepositFlow` that reuses the same real backend — `generateDepositAddress`, WalletConnect `connect` / `sendDeposit`, the Coinbase EIP-681 deeplink, and `DepositRecord` / `DepositTrackingService` phase tracking — in an address-first order, generating the one-time address on open and holding it in hook-local state, then passing it **explicitly as the recipient** to `sendDeposit` / the EIP-681 hook — via a new optional `recipientOverride` arg on the otherwise-unchanged WC primitives (`sendDeposit(amount, recipientOverride?)` / `useDepositViaEip681(amount, recipientOverride?)`, both defaulting to the reducer's `depositAddress` so the Home `useDepositFlow` is byte-for-byte unaffected) — so a wallet-switch disconnect (`SET_DISCONNECTED` resets the reducer to `initialState`, nulling `depositAddress`) or a concurrent Home-flow regenerate, either of which clobbers the shared reducer between generate and send, can't misroute or fail the deposit; this replaced an earlier inline re-assert that re-ran `generateDepositAddress` — a second on-chain + ENS-gateway round-trip — inside the send tap and could throw before sending, the regression behind a "Rainbow connects but the send fails" report) and a `ReceiveFromEthNative` wrapper that hosts the four native screens in an `address → picker → amount → detail` step machine behind a `visible` / `onClose` surface (mirroring `SendFundsLinkNative`). The wrapper renders the steps as a push/pop navigation stack rather than a single visible screen: each `ModalContainerView` screen stays mounted in place beneath the ones above it (strictly increasing `zIndex`, only the top screen interactive), so a forward step slides the new screen in over the current one and a back step pops the top screen off to the right to reveal the previous screen already sitting underneath — instead of tearing the current screen down to the bare Receive page and then re-animating the previous one in (which left a one-frame gap where the Receive page flashed through). Back navigation flips the React step immediately and lets `ModalContainerView`'s `isVisible` drive the slide, rather than each screen running a manual self-dismiss delay. `PaymentLandingScreen`'s `onPaymentMethodTap("ethereum-address")` now opens this wrapper rather than routing to the Home deposit flow via `onDepositFlowStart`, and (2026-06-30) so does the contact-chat **"Deposit"** CTA shown for an L1-wallet contact: `handleContactDeposit` now flips `setReceiveEthVisible(true)` (hiding the chat + clearing the selected contact, and letting the overlay-visibility effect hide the tab bar) instead of the old `setTabBarHidden(false)` → `router.navigate("/(tabs)/")` → `onDepositFlowStart()` bounce to the Home tab, which surfaced the legacy deposit UI from inside the redesigned chat; the legacy deposit flow and its remaining entry points (the Home "Deposit" quick-action and the Home `useDepositFlow` wallet-thread "Deposit again" CTA) are untouched. Because this flow lives on the **non-default Receive tab** while an external wallet re-foregrounds the app via the bare `wallet-mobile://` redirect — which expo-router would otherwise resolve to the default Home tab, stranding the user off the flow (the bug was masked on the legacy flow, which lives *on* Home) — the WalletConnect connect — and the send, which re-foregrounds the wallet again — arm a module-global flag (`src/wallet/pendingReceiveEthReturn.ts`) that `app/+native-intent.tsx` reads as a **non-consuming peek within a TTL** (one send round-trip yields several `wallet-mobile://` returns — session approval, then the chain switch + the transfer signing — so a single-consume would only catch the first) to redirect those returns to `/receive`, where the still-mounted overlay resumes at the amount/detail step. The flag is scoped to this flow alone: it is disarmed when the flow (re)opens or closes **and when the Home deposit flow opens** — so an arm the user abandoned (e.g. cancelling in the wallet and returning via the iOS app-switcher, which fires no deep link to consume it) can't hijack the Home flow's identical `wallet-mobile://` return — with the TTL as a final backstop, so the Home deposit flow still lands on Home. New bundled assets follow the exact-Figma rule: template SVG glyphs `icon-{file-copy,coins,reset-left,question,alert,share-forward-2,shield-check}-line` plus rasters `privacy-shield-eye` / `eth-network-icon` / `wallet-walletconnect` / `wallet-coinbase`. `WalletItem` carries an optional `logoName` (a bundled asset-catalog name): when set the picker row renders that asset instead of fetching the remote `imageUrl` — used for the synthetic WalletConnect row and for Coinbase, whose WalletConnect-CDN logo is a solid-blue placeholder square rather than the brand mark.

The Receive page's "Via payment link" card opens a dedicated **Receive-money-via-link flow** (frames 7406-7050 form / 7406-7051 result) — the requester-side payment-link surface: a shareable link that lets *anyone* pay the user's `@tag`, with an OPTIONAL amount + note and a 7/15/30/60-day expiry. This is the **inverse** of the send-side escrow paylink (§2.3, `SendFundsLinkNative` → `usePaylink` / `PaylinkService`, where the *sender* locks funds for a recipient to *claim*); a receive link locks no funds and deploys no contract. Per a scope decision (2026-06-18) this milestone is **requester-side UI only**: "Create link" generates a *representative* link string client-side (`useReceiveMoneyLink`, `https://<tag>.zk.money/<id>`) with **no paylink-backend write and no on-chain escrow** — what happens when someone *opens* the link (payment routing via a resolver) is deferred, matching the deferred-delivery scope used across the receive/request flow. The flow is one native view, **`NativeReceiveMoneyLink`**, with an internal `form` / `result` step (a single screen whose content swaps, not a multi-screen stack — the `ScreenNavBar` ("Receive money via link") + privacy banner persist across the step), wrapped in `ModalContainerView` and driven by the `useReceiveMoneyLink` step machine + a `ReceiveMoneyLinkNative` wrapper mounted on `PaymentLandingScreen` as an absoluteFill sibling (a `useOverlayVisibility` slot added to both tab-bar aggregate lists, mirroring `ReceiveFromEthNative`). The **form** (7406-7050) shows a shared `OnchainPrivacyBanner` (a purple→cyan gradient card reusing the `privacy-shield-eye` illustration + "Privacy by default" / "This is a one-time unique address. It can't be linked to your zk.money @tag."), a "New payment link" card (Your address `<tag>.zk.money` / Token USDC / Network Ethereum (ERC20)), an optional amount ($10/$25/$50 quick chips + a custom `$` field), an optional note, and a "Link expiration" dropdown that reuses the shared `PaymentLinkExpiration` 7/15/30/60-day enum — over a Back / gradient "Create link" pair. The form's amount/note/expiry are entered natively and emitted via the `onCreateLink` bridge event; the hook formats them (amount → "$N" or "Any amount", expiry → "N days") and flips to the result. The **result** (7406-7051) shows the same banner, a "Share link to get paid" header with the truncated underlined link (the `ChainLinkIconShape` glyph), the gradient-masked QR (the shared `QRCodeCard`, given a new `showLabel: false` option so the link sits above the code per Figma instead of in the card footer), a details card (Amount / Note / Expiry duration), a glass **Share** + gradient **Copy link** pair, and an "Additional information" section (Link expiry — the "About the resolver" info point was dropped); Copy and Share run in React via `expo-clipboard` and React Native `Share`. Nav-back pops result → form (edit & regenerate) then form → close. New bundled assets follow the exact-Figma rule: template SVG glyphs `icon-{shield-user,calendar-close,arrow-down-s}-line` (the banner shield reuses the existing `privacy-shield-eye` raster).

The Send page's "Via payment link" card opens the redesigned **Send-money-via-link flow** (frames 7585-10551/10671 create form / 7585-11728 result) — the send-side escrow paylink (§2.3, `SendFundsLinkNative` → `usePaylink` / `usePaylinkEmail` / `PaylinkService`, which locks the *sender's* USDC for a recipient to *claim*, email-protectable and refundable) re-skinned onto the same "money via link" visual language as the receive-money-link flow above. Confirmed product decision (2026-06-19, AskUserQuestion): this drives the **real escrow paylink**, not a request link — so the entire escrow logic, the cancel/refund orchestration (`useInFlowCancel` ×2 + the symbol-guarded pre-mint windows), and the proving handoff in `SendFundsLinkNative.tsx` are **unchanged**; only the native UI was redesigned. The card now opens the full-screen flow **directly** (`setSendLinkVisible(true)`), bypassing the legacy `NativePaymentLinkIntroSheet` "Send payment" bottom-sheet (left as dead code, same pattern as the withdraw entry-routing), and the old amount → confirm-sheet → success round-trip collapses to **form → proving → result** (`PaymentLinkConfirmSheet` / `PaymentLinkDraft` left unreferenced). The create form (`PaymentLinkAmountView`) shows the shared `OnchainPrivacyBanner`, a "Create your payment link" card (Your address `<tag>.zk.money` / Token USDC / Network Ethereum (ERC20)), a **required** amount ($10/$25/$50 chips + a custom `$` field — the Figma "(optional)" label is dropped since an escrow can't lock $0, so the CTA gates on amount > 0), an optional note, the shared `PaymentLinkExpiration` 7/15/30/60-day dropdown, and a **Protect payment → Require email to claim** toggle + email field (email-only; the X-handle binding stays hidden) — over a Back / gradient "Create link" pair that fires `onSendTap(amount, note, expirationDays, protectionEnabled, "email", email)` straight to `createDirectPaylink` / `createEmailPaylink` (no confirm step). The result (`PaymentLinkSuccessStep`, rewritten from the old `ActivityTransactionDetailSheet` wrapper) shows the banner, a "Share link to send payment" header with the link + `ChainLinkIconShape` + copy glyph, the gradient-masked QR (`QRCodeCard`, `showLabel: false`), a details card (Amount face value / Note / Expiry duration / Validation = the bound email when protected), a glass **Share** + gradient **Copy link** pair, an "Additional information" section (*Link expiry* — the send-adapted *About the link* info point was dropped), and a destructive **Cancel payment link** affordance the Figma omits but the escrow flow needs (→ the in-flow `refunding` step). The note is **display-only** (round-trips via the `onSendTap` `note` field into `successDetail`; not written on-chain). A new bridge `userAddress` prop (from `PaymentLandingScreen`'s `currentUserTag`) feeds the "Your address" row, and `successDetail` gained `note` + `expiryDuration` fields. Tab-bar hiding is already covered by `PaymentLandingScreen`'s `useOverlayVisibility` (`sendLinkVisible` is in the aggregate). **Proving + success animations (2026-06-26, frames 8208-6529 create-loading / 8208-6746 link-ready):** the create flow's `sending`/`success` states are no longer a full-screen circular spinner — they render as two bottom-sheet overlays floating over the *dimmed* create form (`SendFundsLinkContentView`, all native — the `step` plumbing and the entire TS abort/refund orchestration are unchanged; the old per-second `provingElapsed` counter is no longer shown, the Cancel pill being a self-contained native countdown now). While proving, a **"Creating link…"** sheet plays a looping zk-proof Lottie (`generating-zk-proof`) above a gradient **"Cancel (Ns)"** pill with a single leading spinner — the exact Figma loading glyph (Remix `loader-4-line`, a 270° open ring, bundled as `icon-loader-4-line` and continuously rotated, replacing the system `ProgressView`); the same tap still fires `onBack` → the abort path. The "(Ns)" is a **fixed 40s countdown** (a rough proving estimate, owned natively by `PaylinkProvingSheet` via a `@State` `Timer.publish` so it survives parent re-renders), clamping to a plain "Cancel" at 0. It **pauses while the native passkey/WebAuthn signing modal is up** — a user-paced manual step that shouldn't burn the estimate: `MobileAlphaAuthService.createSignFn` brackets the passkey assertion with new `provingProgress.emitSigningStart()` / `emitSigningEnd()` events (`signing-start` / `signing-end`, fired in a `try/finally`), which `SendFundsLinkNative` relays into a `signing` bridge prop the sheet reads as `paused`. (Test-account ECDSA signing never routes through that passkey path, so the countdown simply runs.) On success a one-shot **"Link ready"** checkmark Lottie (`transaction-sent`) plays once and auto-advances to the `PaymentLinkSuccessStep` result via Lottie's completion callback (a 3.5s timer is a fallback for a missed completion), gated on a genuine `sending → success` transition so the refund flow's return to `success` never replays it. Both animations are bundled into `NativeUI.bundle` (`Animations/*.json` in `NativeUI.podspec`) and drawn through a `lottie-ios` (`s.dependency 'lottie-ios'`) wrapper gated behind `#if canImport(Lottie)`, so the standalone PreviewApp — which links no Lottie — still compiles each sheet with a static gradient placeholder (no `generate.rb` rerun, no new `.swift` files). The **refund** proving (`refunding` step, reached from the result's "Cancel payment link") reuses the same `PaylinkProvingSheet` chrome over the dimmed result — a "Cancelling link…" title above the same looping zk-proof Lottie + "Cancel (Ns)" pill (the legacy full-screen circular spinner `refundingView` was removed) — `PaylinkProvingSheet` takes a `title` + cancel-accessibility-id so create and refund share one component. **Proving-animation fill (2026-06-29):** the `generating-zk-proof` Lottie bakes its own rounded `white@10%` card inside an oversized transparent canvas, so the bundled asset was canvas-trimmed to that card (`354×380 → 201×207`, re-centred via the single root null) and `PaylinkAnimationSheet` gained a `contentFillsFrame` flag (passed by `PaylinkProvingSheet`) that drops the now-redundant SwiftUI card + 10pt inset, letting the proving animation fill its `160×164` slot instead of floating small inside a double card. **Success-animation fill (2026-06-30):** the success `transaction-sent` Lottie was redesigned to match — the new asset bakes the same rounded `white@10%` card and drops the old opaque sharp-cornered full-canvas black backdrop, so its bundled copy is now canvas-trimmed the identical way (`354×380 → 201×207`, re-centred via the single root null reusing the proving asset's exact crop offset) and `PaylinkLinkReadySheet` passes `contentFillsFrame: true` too. The "Link ready" / "Money received" checkmark now fills its `160×164` slot exactly like the proving animation instead of floating small inside a double card. (The designer's untrimmed `354×380` drop is the source of truth; the trim is applied to the bundled `NativeUI.bundle` copy only, mirroring the proving asset.)

A paylink the recipient opens — via deeplink or the manual **"Claim a link"** entry — surfaces the redesigned **claim confirmation sheet** (`ClaimPaylinkNative` → `ClaimPaylinkContentView`'s new `confirm` step, frame 8155-6506): a floating `SheetSurface` card over a dimmed scrim (Home shows through) with a back arrow, a gold **"Owes you"** pill, the amount, a purple→cyan-bordered **"Sent from"** card, a Date / **● Pending** (gold) details card, and **Close / Accept**. This **fully replaces** the old paste-parsed `Payment Details` card + per-flavor Claim/Apple/Google button stack; the URL-paste `input` step is kept only for the manual entry (on a successful parse it advances to `confirm`; a deeplink shows a loading shell then `confirm`; a parse failure renders inline in the sheet). **Accept routes by flavor** and the existing claim machinery is untouched: a `Direct` link (or a matched cached zkJWT proof) claims immediately via `claimDirectPaylink` / the cached path, while an email/ZK link reveals an Apple/Google choice (`onClaimWithApple` / `onClaimWithGoogle`) → OAuth → prove → claim — all behind the same `useInFlowCancel` symbol-guarded cancel/proving orchestration as before. **Close** (the leading button — relabelled from "Decline" 2026-06-29 since you don't *decline* a paylink, you just ignore it) simply dismisses the sheet (`onBack` → `handleBack`); a closed link is **not** remembered — the front-core `PaylinkDismissalStore` (and its `onDecline` → `handleDecline` handler, the `DISMISSED_PAYLINKS_STORAGE_KEY`, and the `paylinkHashFromUrl` dedupe helper) was removed 2026-07-01 because declining a paylink isn't a meaningful concept, so re-opening the same deeplink just re-presents the sheet. The claim overlay was **lifted out of the Send tab to a global root mount**: `PaylinkClaimMount` (reading a new `PaylinkClaimProvider`) sits next to the `Stack` in `app/_layout.tsx`, inside `BottomSheetProvider` (for tab-bar hiding) and `ObsidionAppProvider` (for the claim hooks), so a deeplink can present the sheet over **Home**, not only inside the Send landing; `PaymentLandingScreen`'s `claim-paylink` card now calls `usePaylinkClaim().openClaimManual()` instead of a local `useOverlayVisibility` slot. **Deeplinks** are handled by `usePaylinkDeeplink` (`Linking.getInitialURL` cold + an `addEventListener("url")` warm subscription): it recognises `zkmoney://claim/<hash>#<key>` (custom scheme — registered **only** in the native `Info.plist` `CFBundleURLTypes`, testable now without AASA) and `https://claim.zk.money/<hash>#<key>` (universal link — `applinks:claim.zk.money` in `app.json` + the iOS entitlements; the `apple-app-site-association` host file on `claim.zk.money` is out-of-repo and deferred), normalises either shape to the canonical https form (`src/utils/paylinkUrl.ts`, which rewrites the custom scheme before parsing since RN's `URL` is flaky on non-special schemes) and calls `openClaim`. The `zkmoney` scheme is registered **only natively** (`Info.plist` `CFBundleURLTypes`), kept out of `app.json` `scheme` — but that alone is not enough, because expo-router extracts a route path from **any** incoming deeplink (stripping the scheme and **dropping the `#key` fragment**) and renders its built-in **"Unmatched Route"** screen for the unmatched `claim/<hash>` path. The fix is **`app/+native-intent.tsx`**: its `redirectSystemPath` returns `null` (= "no redirection") for any paylink deeplink (`zkmoney://` / `claim.zk.money/` / a `claim/…` path), for both the cold-launch initial URL and warm `url` events, so the router leaves the current screen alone. (The same hook also redirects an **armed Receive-from-Eth WalletConnect return** — a bare `wallet-mobile://` — to `/receive` instead of passing it through to the default Home tab; see §3.4's Receive-from-an-Ethereum-address flow for the `pendingReceiveEthReturn` flag that scopes this to that flow alone.) The real claim runs through `usePaylinkDeeplink`'s raw react-native `Linking.getInitialURL` / `addEventListener("url")` — a path **independent** of the expo-router hook, so it still receives the full URL with the fragment intact. **Data gap:** `PaylinkService.parsePaylinkUrl` yields only amount + flavor (no sender, no creation date), so **"Sent from"** defaults to **"Someone"** (a prop a future claim-from-contact-chat path can fill) and **Date** shows the open time; the gold **"Owes you"** badge matches the Figma verbatim. **Temporary share behavior:** until the universal link's AASA host file is verified, every actionable handoff of a paylink emits the **`zkmoney://claim/<hash>#<key>` deeplink** so a copied/shared/scanned link actually opens the app, while the **displayed link text keeps the clean `https://claim.zk.money/…` form**. Two mirror helpers are the revert points (each returns its input unchanged once the universal link is live): TS `deeplinkPaylinkUrl` (`src/utils/paylinkUrl.ts`) powers **copy + share** at all three paylink-detail sites — the send success screen (`SendFundsLinkNative`, incl. the auto-copy-on-create), and the activity **and** Home tab paylink tx-details (`handlePaylinkCopy` / `handlePaylinkShare`) — and the Swift `paylinkDeeplink` (`QRCodeCard.swift`) powers the **QR payload** at both QR sites (`PaymentLinkSuccessStep` and the tx-detail `qrOverlay`, whose `QRCodeCard` now takes a separate `displayLabel` so the code encodes the deeplink while the label under it still shows `claim.zk.money`).

**Inline claim (2026-06-29).** The claim no longer leaves the modal for a full-screen Aurora takeover: tapping **Accept** swaps the confirm sheet for a dedicated **loading view that mirrors the link-creation proving sheet** — the send flow's `PaylinkProvingSheet` (the looping `generating-zk-proof` Lottie + a gradient **Cancel** button carrying the shared `PaylinkSpinner` and a `Cancel (Ns)` countdown that **pauses while the passkey/WebAuthn modal is up**), titled "Claiming…". The countdown + spinner live entirely in that shared sheet; the confirm step's **Close / Accept** buttons are unchanged (no disabled/spinner state). The countdown-pause is wired like the send flow: `ClaimPaylinkNative` subscribes to `provingProgress` `signing-start`/`signing-end` (gated on `step === "claiming"`) → a new `signing` state → a new `signing` native prop → `ClaimPaylinkViewModel.signing` → the proving sheet's `paused`. The proving sheet's Cancel button routes to the existing `onCancelClaim` → `handleCancelClaim` (the `useInFlowCancel` symbol-guarded cancel path, unchanged). When the claim reaches Mining the modal swaps to a one-shot **"Money received"** checkmark (Figma 8233-8023) — the send flow's `PaylinkLinkReadySheet` (generalised with a `title` param + a one-shot `onFinished` guard, and its `PaylinkSpinner` un-`private`d for reuse) over the `transaction-sent` Lottie — which auto-closes the modal on completion (replacing the old "Claimed!" + manual Done page). A claim that fails surfaces inline in the confirm sheet (`claimErrorBody`: Retry / Close) instead of the dropped full-screen error step. `body_` now routes `confirm`/`error` → the confirm sheet, `claiming`/`cleaning-up` → the proving sheet, `success` → the "Money received" sheet, and `input` → the manual-paste Aurora screen; the former full-screen `claiming`/`success`/`error`/`cleaning-up` step views were removed. `provingStage`/`provingElapsed` are now unread by the native view (left as dead props/fields).

**Claim sheet copy + provider CTAs (2026-06-29).** The `confirm` sheet's ready state gained the Figma's **"Claim your payment"** heading plus a step-aware subtitle (Figma 8296-8419 direct / 8296-8607 email): in the initial Close / Accept state it reads *"Accept to receive money in your account"*, and once **Accept** reveals the provider choice for an email/ZK link it switches to *"Verify your identity to receive funds securely to your account."* (driven by the existing `showingProviders` reveal state, no new VM field). The revealed Apple/Google choice was **rearranged to match Figma 8296-8607**: both are now purple→cyan **gradient** capsules with **Google on top** — the real multicolor mark from a new `google-logo` imageset in `native-ui/ios/Assets.xcassets`, drawn via `Image("google-logo", bundle: NativeUIBundle.bundle)` per the asset-bundle gotcha — and **Apple below** (the `apple.logo` SF Symbol, the codebase's canonical Apple glyph), separated by an **"or"** divider and relabelled **"Claim with Google" / "Claim with Apple"** (was an Apple-primary-gradient / Google-glass stack reading "Continue with …"). The amount / note / expiry-duration detail rows the Figma draws stay **omitted** — `parsePaylinkUrl` yields neither (same data gap as the §3.4 unclaimed-paylink history detail, 2026-06-26). The Figma's wrong-email banner (8296-9158, *"This payment was sent to a different email."*) is **deferred** (decision 2026-06-29): there is no dedicated email-mismatch signal today — every provider-claim failure routes to `claimErrorBody` — so it will be wired once the SDK emits a real mismatch code rather than string-matching an opaque circuit error.

The **send-to-an-existing-zk.money-user flow** (frames 7402-2313 home → 7304-7588 "Send money" landing → 7458-2456/2516/2626 Contacts → 7458-5514 chat → 7458-5577/5629/5701 amount → 7458-5857 confirm → 7458-6101 sending → 7458-6198 chat "Sending..." → 7458-6276 sent-detail pending → 7458-6393 chat completed → 7458-6488 sent-detail completed → 7585-7142 sent-detail canceled) reuses the existing send pipeline (`usePaymentFlow`, `FlowMode='send'`) wholesale; this milestone (2026-06-19) is a UI redesign of `FlowMode='send'` onto the same single-card amount screen, unified confirm sheet, and unified detail-sheet body the request flow already uses (above). Two behaviours are genuinely new. **(1) The in-flow Cancel button + at-signature hand-off** (frame 7458-6101, reworked 2026-06-30): the send `sending` step dropped its 5-second undo window and adopts the paylink create/claim + withdraw cancel model (§3.4) — `onConfirmTap` calls `handleConfirmSend` directly (no `startSendWithWindow`), and the gradient "Cancel" capsule is a **SwiftUI-local fixed 20s proving estimate** in a private `SendProvingCancelButton` (mirroring `PaylinkProvingSheet` / `WithdrawCancelButton`, but 20s rather than their 40s since the send sheet leaves at signature so the countdown is only briefly visible), not the per-second `cancelCountdown` prop — it **pauses while the native passkey/WebAuthn modal is up** (a new `signing` bridge prop relayed from `provingProgress` `signing-start`/`signing-end`, read as `paused`) and **keeps spinning past 0** (the label clamps to a plain "Cancel"). The modal **hands off to the chat the moment the signature succeeds** rather than on a timer: because the passkey assertion is captured in `buildSendRequest` *before* the wallet opens `withProvingScope`, the first proving `stage-start` means the user just signed, so `usePaymentFlow`'s stage-start handler flips `flowStep` → `handed-off` + fires `onSendComplete()` when `flowStepRef === "sending"` (fires once; `txHash` resolution is the fallback hand-off; this also covers the `IS_TEST_ACCOUNT` ECDSA path, which emits no signing events but still proves). This is deliberately *earlier* than the withdraw flow's submit-time dismiss — it matches the product ask (2026-06-30) that the send sheet disappear straight after Face ID, with proving/submit/mining continuing detached on the chat bubble + Activity row. Cancelling before signing aborts the prove off-chain (the existing `cancel()` → `useInFlowCancel` → `wallet.requestLocalCancel` path, which writes the synth row CANCELLED); a **declined** passkey (a pre-hand-off failure, tracked by a new `signedHandoffRef`) keeps the user in the flow — `handleConfirmSend`'s catch returns to the confirm recap with inputs preserved and marks the synth row CANCELLED, distinct from a post-hand-off background failure which writes the row FAILED (the sheet is already gone, so its `failed` step is benign). Request mode is untouched: it keeps its real 5-second `cancelCountdown` undo window (`cancelWindowArea`, frame 7458-3457), since a request genuinely persists only at 0. **(2) No full-screen success**: the send dismisses straight to the chat (the vestigial `success`/`SendSuccessView` step is unreachable on the modern send path), where the optimistic outgoing bubble (`ContactChatBubble.outgoingSendBubble`) shows a white "Sending..." footer + spinner on its purple→cyan gradient while `pending` (frame 7458-6198) and flips to a timestamp + green double-check when the detached mining-wait writes SUCCESS and `refreshTransactions` re-derives the chat (frame 7458-6393). Tapping a sent bubble opens the **sent-transfer detail** (the new `ContactChatDetailSheet` `.sentTransfer(status:)` variant, mapped from the bubble's `ContactChatMessage.Status` in `ContactDetailContentView.sentDetailStatus`): a "Send to" gradient-bordered card + the unified Date/Fees/Transaction ID/Status body, with the Status row and footer driven by status — `pending` shows an amber spinner + a "Cancel payment" destructive capsule (frame 7458-6276), `completed` shows a green "Completed" + "See all N transactions" (frame 7458-6488), and `canceled`/`failed` show a pink "Canceled"/"Failed" with the amount struck through and the pill tinted pink, no footer (frame 7585-7142). "Cancel payment" (`onCancelPayment` bridge event → `paymentFlow.cancel()`) reuses the same off-chain abort: it cancels the send while it is still proving (the realistic window once the sheet has handed off at signature and proving continues detached); an already-submitted tx is remediated from the Activity tab's tx-detail (the existing on-chain replacement-cancel surface, `useActivityRowRemediation`), not duplicated inline. Onchain deposit/withdrawal bubbles keep the legacy From/To detail layout (`.transfer(isSent:)`); only P2P sends use `.sentTransfer`.

The **send-to-an-Ethereum-address flow** (the L2→L1 withdraw, frames 7458-8318 recipient picker → 7585-8932/9344 address form → 7585-7386 connect-mobile-wallet picker → 7458-5366/7585-9149 amount → 7585-9420 confirm → 7585-9570 sending → 7585-9703 sent-detail pending → 7585-9891 sent-detail completed; the two Rainbow frames 7585-7419/7425 illustrate the external wallet's own WalletConnect handshake UI — now triggered live (2026-06-30; see the connect-wallet picker below), though we render no custom screens for it: the wallet app shows its own approval) reuses the existing `useWithdrawFlow` pipeline (`initiate` → `goToConfirm` → `submit` → detached mining-wait + `WithdrawalTrackingService`) wholesale; this milestone (2026-06-19) is a SwiftUI + thin-TS redesign of the three withdraw screens onto the send visual language, with the recipient an L1 address (not a contact) and Token (USDC) / Network (Ethereum ERC20) rows on the cards. The recipient screen (`OnchainWithdrawContentView`, driven via `useWithdrawIntegration`) splits the legacy combined picker+form: **`.recent`** (frame 02) is an intro "Paste or type an address" gradient-circle card (`icon-eth-line`) → the form, the recent NAMED wallets list (the `recentWithdrawWallets` memo, deduped from `l1WalletContacts` + past deposits; tapping a row skips the form straight to the amount step), an "or" divider, and a "Connect your mobile wallet" card (`icon-mobile-download-line`) → the picker; **`.form`** (frames 03/04, a `startMode="form"` landing used by the chat-bubble Withdraw entry and the connect-wallet entry) is "Paste or type an address" — a "Wallet name" field + an "Address" field (`icon-qr-scan-line` shown as decoration, scanner deferred; `icon-file-copy-fill` pastes) + Back / Continue, NO amount/network/eta. The `.recent` ↔ `.form` flip animates as a horizontal nav-push — paired `.move(edge:)` slide transitions (recent from the leading edge, form from the trailing edge) wrapped in the existing `withAnimation`, replacing the default fade-and-resize so the flip matches the push between the flow's other overlays. Continue fires `onSubmit(address, alias, provenance)` → `initiate` (lands WithdrawFunds on its `amount` step) and, when the user named the wallet, persists it via `upsertSavedL1WalletContact` (provenance `saved-recipient`, provider `manual`) so it resurfaces under "Recent" next time. Backing out of the `amount` step returns to the recipient screen, kept mounted **at rest underneath** the opaque amount overlay (`handleOnchainWithdrawSubmit` no longer hides `OnchainWithdraw` when advancing to `amount`): `handleWithdrawBack` just hides WithdrawFunds, uncovering the recipient screen in place — no slide-in from the right and no flash of the Send landing behind it (`ModalContainerView` animates in on every false→true, so a re-show would otherwise slide the picker over the page underneath). It keeps its last surface (recent picker, or the typed / prefilled form) via its own SwiftUI `@State`, and the prefill is not cleared on advance. The picker is hidden only when advancing PAST `amount` to `confirm` (`handleWithdrawAmountEntered`), invisibly under the still-covering overlay, and re-shown (also invisibly) on `confirm → amount` back — so completing the withdraw (`handleWithdrawDone`) reveals the Send landing rather than briefly uncovering the picker. The flow stays `active` throughout so it never drops back to the Send landing mid-flow. The "Connect your mobile wallet" picker (frame 05) **reuses `NativeReceiveWalletPickerView` verbatim** (its title is already "Connect your\nmobile wallet") and, as of 2026-06-30, runs the **live Reown/WalletConnect connect** on the send side too — the deferred stub (which only pre-filled the wallet *name* into the manual form, the user's complaint) is gone. Tapping a wallet uses the same global `useWalletConnect` context the deposit + Receive-from-Eth flows use to open the external wallet, read back the connected account, and use it as the withdrawal **recipient**: `handleWalletPickerTap` (mirroring `useReceiveFromEth.handleWalletTap`) drops any stale session, arms the deep-link return, and `connect(wallet)`s fire-and-forget — the synthetic "Wallet Connect" row opens the AppKit modal via `connect()`, and a re-tap of the already-connected wallet (badged via `isConnected`) reuses its cached address with no round-trip. The picker stays visible while the app backgrounds to the wallet (no intermediate spinner, as in the deposit flow); a `prevConnectionStatus`-ref auto-navigate effect in `useWithdrawIntegration` watches for the not-connected→connected transition — scoped to the instance that asked via a `connectInitiatedRef` and to the still-visible picker — and on arrival lands the `.form` with the connected address prefilled (provenance `deposit-attested`), reusing the recent-path prop ordering (prefill set in one commit; the picker hidden, uncovering `OnchainWithdraw`; `startMode` flipped recent → form on the next frame). Coinbase routes through AppKit's `CoinbaseConnector`, which returns an account like the WC-v2 wallets (the deposit flow's EIP-681 path is a deposit-only amount-prefill choice, not an address-retrieval limitation). Because the connect launches an external wallet that re-foregrounds the app via the bare `wallet-mobile://` redirect — which expo-router resolves to the default Home tab, stranding the **Send tab** mount (the same hazard the Receive-from-Eth flow handles) — the connect arms a module-global flag (`src/wallet/pendingWithdrawReturn.ts`, storing the **target route**) that `app/+native-intent.tsx` peeks within a TTL (after the Receive-from-Eth check) to redirect the return to the armed route: `/payments` for the Send-landing mount (which passes `returnRoute="/payments"` to `WithdrawFlowNative`); the Home-tab mount omits `returnRoute`, since its bare return already resolves to Home. That out-of-React `redirectSystemPath` redirect proved **insufficient on its own** — MetaMask's foreground-return does not reliably re-trigger it and stranded the user on the default Home tab (2026-06-30 fix) — so the landing path **also re-focuses the tab from React**: `landConnectedRecipient` navigates to the explicit `(tabs)`-group form (`/(tabs)/payments`, built from `returnRoute`) — NOT the bare `/payments`, which is the canonical URL the deep-link redirect uses but does **not** focus a NativeTab programmatically (the codebase navigates to tabs only via `/(tabs)/…`) — at the moment the connected address arrives (the same event that lands the recipient form), deterministically returning the user to the flow's tab regardless of the redirect; the redirect is kept as a best-effort immediate switch (and for the returned-before-connected gap). The flag is **non-consuming** (kept armed across the round-trip, mirroring `pendingReceiveEthReturn`, since one connect can yield several `wallet-mobile://` foregrounds and clearing on the first would bounce a later one to Home); it is disarmed on the withdraw flow's open/close **and when the Home deposit flow opens** (`openDepositFlow` now clears it alongside the Receive-from-Eth flag, so an abandoned arm can't hijack the Home flow's identical `wallet-mobile://` return), with the TTL as backstop; the withdraw open also clears the Receive-from-Eth flag so an active withdraw isn't hijacked by a stale receive arm (native-intent checks receive first, so the reverse needs no extra clear). `WithdrawFundsContentView` was rewritten to the same surfaces as the contact-send sheets (subviews copied into the Withdrawals folder, NOT imported, so the shared contact flow can't regress): **amount** (08/09) is the single glass "Send ↗" card over a signless `$amount` + a `Balance: $X` / `MAX` row + a Token/Network hairline card + `$10/$25/$50/$250` chips + the system decimal-pad + a "Send money" CTA (overspend → pink amount + "You don't have enough balance." + no-op CTA); **confirm** (10) is a floating sheet — "Confirm details" + back chevron, a "Send to" gradient-bordered address card, a Date/Fees(Free)/Estimated time/Amount table, the Token/Network card, and "Confirm & Send". Two behaviours mirror the send flow. **(1) The cancel countdown** (frame 11, reworked 2026-06-29): "Confirm & Send" calls `startWithdraw`, which kicks off `submit()` (it synchronously flips to `sending`, showing the gradient "Cancel (Ns)" capsule). Adopting the paylink create/claim cancel model verbatim (§3.4), that countdown is now a **SwiftUI-local fixed 40s proving estimate** — a `@State` `Timer.publish` in a private `WithdrawCancelButton` (mirroring `PaylinkProvingSheet`), not the old per-second `cancelCountdown` prop pushed from TS — that **pauses while the native passkey/WebAuthn modal is up** (a new `signing` bridge prop relayed from `provingProgress` `signing-start`/`signing-end`, read as `paused`, so the user-paced manual signature doesn't burn the estimate) and **keeps spinning past 0** (the label clamps to a plain "Cancel", the `RotatingSpinnerIcon` keeps turning). The countdown is **purely cosmetic**: the modal flips to the in-flow `detail` step **only** when the L2 burn is actually submitted (the `stepRef`-guarded `submit` txHash hand-off, retargeted from the old dismiss-to-home `success`), never on a timer. This replaces the earlier stubbed 5s window, whose 0-tick closed the cancel affordance after 5s regardless of real proving time. Cancelling aborts the prove off-chain via `cancel()` (`useInFlowCancel` → `wallet.requestLocalCancel`). **(2) An in-flow sent-detail** (product decision: live-tracked, replacing the old straight-to-home dismiss; frames 12/13): the `detail` step renders a sent-transfer sheet ("Sent ↗" pill + `$amount` + "Send to" card + Date/Fees/Estimated time + Status + Token/Network) whose Status is fed live from the active `WithdrawalRecord` via a `WithdrawalStorage.onListChanged` subscription in `useWithdrawIntegration` — phase `done` → green "Completed", `failed` → "Failed", else an amber spinner + a best-effort ETA (`etaText`, e.g. "~15 minutes"; there is no authoritative remaining-time source, so the precise "3 minutes…" countdown is not wired). "Cancel transaction" (pending only) calls `withdrawFlow.cancel()` — relaxed to fire on `sending` **or** `detail`: an off-chain abort if the burn is still pre-submit, else the existing `onTooLate` "already sent — view in Activity" path (on-chain replacement-cancel lives in the Activity tx-detail via `useActivityRowRemediation`, per the in-flow-owns-pre-submit / Activity-owns-post-submit cancel split). The send-landing "To an Ethereum address" card opens this picker **in place** (`PaymentLandingScreen` mounts its own `WithdrawFlowNative` in the send variant and calls `withdrawRef.openSendToL1()` directly), matching Figma frame 01 → 02 — this in-page mount (2026-06-30) replaced an earlier cross-tab bounce (`router.navigate("/(tabs)/")` → `onWithdrawFlowStart` → the Home-tab `WithdrawFlowNative`) that surfaced the withdraw screens on Home, so backing out landed on Home instead of the Send landing and the entry transition was a tab switch rather than the in-page push the other "other ways to send" flows use. The recents list is shared via the extracted `buildRecentWithdrawWallets(l1WalletContacts, visibleDeposits)` helper (`components/WithdrawFlow/recentWallets.ts`, re-exported from `components/WithdrawFlow/index.tsx`) so the Send-landing and Home mounts show an identical "Recent" list. The card skips the legacy Deposit/Withdraw chooser sheet (`NativeOnchainTransferSheetView`), which is now obsolete on the send side (deposit lives on the Receive landing's "From an Ethereum address" card) and, together with the bottom-sheet `AddressEntrySheet` (mounted in `WithdrawFlowNative` but never opened by the live path), is left as dead code pending cleanup. (The Send/Receive-landing contact-chat "Withdraw" CTA for an L1-wallet contact, `handleContactWithdraw`, still hands off cross-tab to the Home mount via `onWithdrawFlowStartForLinkedWallet` — not migrated to an in-page mount this pass.) The bottom tab bar is hidden over the whole flow by whichever screen hosts the active mount; `WithdrawFlowNative` reports its open state via `onActiveChange` and never calls `setTabBarHidden` itself (a second writer raced the host effect and left the bar visible over the withdraw screens). On the Send landing the flag (`withdrawActive`) is folded into `PaymentLandingScreen`'s `paymentsOverlayHidesTabBar` effect alongside the other in-page overlays; Home keeps its own `WithdrawFlowNative` (for the Home contact-chat Withdraw and the cross-tab Activity linked-wallet entry `onWithdrawFlowStartForLinkedWallet`) and folds its `withdrawFlowActive` into the Home single-writer effect's `shouldHide` alongside the deposit / connect-wallet / top-overlay states.

**Linked-wallet contact identity + labels (2026-06-25).** An L1 (`ethereum-l1`) wallet contact is the bridge counterparty shown on deposit/withdrawal rows, in the contacts list, and as a contact-chat. Previously `ContactStorage` keyed L1 contacts by `(provider, addressLower)` (`sameL1WalletIdentity`), so the same address saved manually for a withdrawal (`upsertSavedL1WalletContact`, provider `manual`) and later attested by a deposit (`upsertDepositL1WalletContact`, the real wallet slug or `unknown`) forked into **two** contacts — a visible duplicate in the directory, and a deposit labelled "External Wallet" instead of the user's saved name (while the withdrawal read correctly off `WithdrawalRecord.recipientAlias`). Now `sameL1WalletIdentity` treats a **generic provider** (`unknown` / `manual` / empty) as a wildcard: same-address rows collapse when either side is generic, while two genuinely-different real slugs (rainbow vs metamask) still stay distinct. The shared `mergeL1Contacts` keeps the **user's saved label** over an auto provider name / the "External Wallet" placeholder (`mergeL1Name`), upgrades the merged row to the real provider slug (`mergeProvider`, canonicalizing an all-generic pair to `"unknown"` for a stable row id), and keeps the stronger provenance. The provider-matching rule is factored into one `l1ProvidersMatch` helper shared by `sameL1WalletIdentity` (dedup-on-write) **and** `matchesIdentity` (the `removeEntry`/`modifyEntry` targeting): both wildcard generic providers, so a delete whose target provider came from the source deposit record (often `"unknown"`) still hits the collapsed row even after its provider upgraded to a real slug — without that symmetry the delete silently no-ops. A one-time `doLoad` reconciliation (`reconcileL1Duplicates`) collapses any pre-existing duplicates on next launch (two genuinely-different real providers survive it). On the display side a known wallet now shows its **label** everywhere — the contacts list row (`ContactRowView`, label over the muted address; an unknown wallet shows the truncated address + an "Ethereum wallet" subtitle), the contact-chat title (`PaymentContact.handleName`/`handleSuffix`, gated on `hasUserLabel`), and the transaction-detail identity card (`ActivityTransactionDetailSheet.identityValue`, which prefers `contact.name` for L1 over the raw-address `displayHandle`) — falling back to the raw address only for an **unknown** wallet (no label, or the "External Wallet" placeholder). The deposit's row + detail counterparty/Account now resolve the saved label by funding address (`fundingFromAddress ?? walletAddress`) against the contacts directory — `enrichTxDetailWithContact` overrides the deposit counterparty for a labelled L1 contact (and rewrites its detail rows to the withdrawal layout — see "Simplified deposit tx-detail" below), and a `resolveWalletLabel` pass feeds the activity/home list rows (`transformDeposits` / `transformInFlightDeposits`) — mirroring the withdrawal's `recipientAlias`, so a deposit from a saved wallet reads with the user's label. `isRealWalletLabel` (mobile) / `isUserLabel` (front-core) share the "not empty, not 'External Wallet'" rule across both layers. **Mint-funded deposits → "Faucet" (2026-06-25).** A deposit funded by a token mint (a faucet drip) carries the **zero address** as its on-chain funder — the ENS-gateway Transfer scan reports the ERC-20 mint's `from`, which is `0x0` (40-hex). The zero address passes viem's `isAddress`, so it previously persisted as a bogus "External Wallet" L1 contact and surfaced as "External Wallet" / a truncated "0x000…" on the deposit row, tx-detail sheet, contacts list, and post-deposit wallet thread. Now the shared `isZeroAddress` helper (`@obsidion/front-core`) is consulted at every funder surface: `upsertDepositL1WalletContact` / `upsertSavedL1WalletContact` skip the write (no mint contact is ever stored), `isPaymentContactEntry` filters any already-persisted zero contact out of the directory (and thus out of `resolveWalletLabel` / contact resolution), the deposit row (`transformDeposits` / `transformInFlightDeposits`), the deposit tx-detail (`buildDepositDetail` — counterparty + Account read "Faucet", the zero "Address" row is dropped), and the post-deposit wallet thread (`walletThreadContact`) all render **"Faucet"**, and `enrichTxDetailWithContact` short-circuits for a zero-address counterparty so no stale contact can re-attach the placeholder. (Distinct from the P2P-receive "Faucet" label on a zero-`from` `TokenTransaction`, which is handled in `resolveReceiveCounterparty` — see the activity-feed paragraph above.) **Simplified deposit tx-detail (2026-06-29).** The "Provider" row was dropped from every deposit's tx-detail (`buildDepositDetail`) — it duplicated the wallet name the "Account" row already carries. And a deposit from a **known** (user-labelled) L1 wallet now renders the **same info rows as the matching withdrawal-to-L1**: `enrichTxDetailWithContact` rewrites the labelled-deposit rows to `Linked Wallet` (the saved label, replacing "Account") / `Address` / `Created on` / `Transaction ID`, dropping the deposit-only "Status" row (the status badge at the foot of the detail card already conveys it). So a deposit from and a withdrawal to the same saved wallet read identically (modulo the directional "Receive from" / "Send to" identity card). A deposit from an *unknown* wallet keeps its `Status` / `Account` ("External Wallet") / `Address` / `Created on` / `Transaction ID` rows (only "Provider" is removed). **No "External Wallet"/$0 flash on the WalletConnect deposit (2026-06-30).** The receive-from-Ethereum flow pre-registers an `awaiting_funds` placeholder (`registerAwaitingFundsDeposit`) the instant its stealth address is generated — before a wallet is picked or an amount typed — so that record carries `walletName` "External Wallet" and an empty amount. `DepositStorage.upsert(addr, patch, fallback)` only applies `fallback` when it *creates* a record, so the WC `sendDeposit` persist must carry the authoritative wallet metadata (`walletName` / `walletAddress` / `walletProvider` / `walletImageUrl` / the real `l1TxHash` / `amount`) in the always-merged `patch` (2nd arg), not `fallback` — otherwise the pre-existing placeholder kept "External Wallet"/"$0" the instant the deposit became visible (`l1_pending`), only self-correcting seconds later once the gateway backfilled `fundingAmount`/`fundingFromAddress` (resolved to the saved label via `resolveWalletLabel`). `walletName`/`walletImageUrl` are added to the patch only when known so an undefined value never clobbers the placeholder's; `fallback` is retained verbatim for the no-placeholder path (a deposit never pre-registered).

The **Profile section** was redesigned (frames 7585-11951 screen / 7585-11952 QR sheet / 7585-11953 scanner) into the screen reached from the Home avatar. `ProfileTabContentView` moved the QR entry out of the header into the **nav-bar trailing slot** (a 40pt purple→cyan gradient circle with the exact Figma `icon-qr-code-line` glyph, gated on the user having a tag, → `onShowTagQR`; the old in-header glass `qrcode` button is removed), the gradient avatar now renders the **handle's initial** (falling back to the person glyph pre-claim) instead of `person.fill`, the support card gained a **"More options"** section title (alongside the existing "Socials" card), and a destructive **Log out** button (pink-tinted card, `AppTheme.accentPink` on `pinkSurface`) was added at the bottom → the existing `onResetTap`. **Log out reuses the reset machinery**: `resetApp()` (`src/utils/resetApp.ts`, now taking optional `{ title, message, confirmLabel }`) wipes AsyncStorage + the master/Grumpkin Keychain slots + the PXE SQLite stores and reloads, but deliberately preserves the passkey identity map and the iOS passkey, so the user signs back in with the **same passkey** (the MSK is re-derived from the passkey PRF on next login) — Profile relabels the confirmation as "Log out" / "You'll be signed out on this device…", while shake-to-reset and the boot-error screen keep the default "Reset App" copy. The QR button opens the shared **"Share link to get paid" sheet** (`QRCodeView`, hosted by `NativeQRView`), rewritten from the old full-screen avatar+QR+Share/Scan screen into a **floating bottom-sheet custom overlay** — a dark scrim that dims the still-mounted host behind it (Profile / Contacts / Home) plus a `SheetSurface` card (rounded on all corners, floating above the bottom with side + bottom margins) that slides up and is drag-/scrim-dismissable, mirroring the Receive-funds / onboarding sheets; its content is a "Share link to get paid" title + "Scan to get paid by anyone, even if they are not on zk.money" subtitle, the `QRCodeCard` rendered in its **inverted colorway** (a new `invert: true` option — **white** QR modules knocked out of the brand gradient with the card's single gradient showing through behind both the QR and its footer, matching Figma 7585-11952, vs the default gradient-modules-on-white card the paylink result screens keep) at a coarser `correctionLevel: "M"` (the ~29-module grid the Figma shows, vs the default `"H"` the paylink screens keep) plus an optional `onCopy` inline-copy affordance (default-off so the receive/send paylink callers are unaffected), a glass **Share** + gradient **Copy link** pair (the `icon-share-forward-2-line` / `icon-file-copy-line` styling from `PaymentLinkSuccessStep`), and a **"Paying someone? Scan instead →"** CTA. **All three surfaces** (Home, Profile, and the Contacts reuse on `PaymentLandingScreen`) now encode a **fresh single-use serverless handshake link** (`{tag}.zk.money/connect#<packet>` — the §2.7 inline codec) minted per display by `useQRHandshakeShare`, which records the per-share `uuid` in `IssuedConnectStorage` for connect-back matching (the alpha→redesign merge swapped the QR backend on Home + Profile; Contacts was migrated to match, so the static `buildUserQRPayload` link is no longer rendered anywhere — that helper is now unused). Copy/Share run in React via `expo-clipboard` / React Native `Share`. The bridge (`NativeQRView`) dropped the now-unused `userName` / `userHandle` props and the `onHelp` / `onScan` events and gained `onCopy` (so alpha's handshake link flows into the redesigned card, with Copy copying the single-use link); `visible` drives the present/dismiss animation, but all three mounts are now **conditionally rendered** — only when `useQRHandshakeShare`'s `status === "ready"`, with a minting/error overlay (spinner or "Try again") covering the not-ready state. The **same sheet is reused on Contacts**: the top-right QR button's `onShowMyCode` event (previously declared in `ContactsView` but unwired) is now plumbed through `NativeContactsModule` / `NativeContactsExpoView` / `NativeContactsViewProps`, and `PaymentLandingScreen` mounts a `NativeQRView` driven by its `currentUserTag`. The **scanner** (Figma 7585-11953 — the existing `QRScannerView` AVFoundation scanner with torch + gradient corner brackets + animated scan line, unchanged) is reached from the sheet's "Scan instead" CTA via `.fullScreenCover`; a scanned payload on all three surfaces routes through `useQRHandshakeScan` (the §2.7 handshake `/connect#…` path first, falling back to the bare-tag `openTag` handoff for a plain `*.zk.money` link). The lone exact-icon exception is the small "Scan instead" arrow, which uses the SF Symbol `arrow.right` (no `icon-arrow-right-line` asset exists yet).

All sheets share one chrome for visual homogeneity, keyed off a single `AppTheme.sheetSurface` color (`#212121`), a single drag-handle primitive (`SheetDragHandle`, a 64×4 white capsule at opacity 0.3), and a single 24pt corner radius across every presentation path. **Every product sheet floats** — a bottom-anchored, all-corner-rounded card over a dimmed scrim with side + bottom margins; none dock flush to the screen edge (product decision, 2026-06-23). Adoption paths, by how the sheet is presented: **Floating overlays via `floatingSheet`** (`Components/Modal/ConfirmationSheetParts.swift`) — the primary path for bottom sheets. The `.floatingSheet(isPresented:dismissible:)` view modifier draws a dimmed scrim plus a bottom-anchored `sheetSurface` card (24pt corners, 12pt side/bottom margins) with swipe-down-to-dismiss: a downward drag past a distance/velocity threshold dismisses, else the card springs back, and the scrim lightens as it's pulled (`dismissible: false` freezes it, e.g. mid-proving). Content must hug its height and must not self-draw a background — the modifier draws the card. Used by the request/transfer detail sheets (`ContactChatDetailSheet`), the contact profile sheet, the paylink confirm sheet, and the deposit confirm sheet; the request confirm modal uses the same pattern hand-rolled inline in `ContactAmountFlowContentView` (it predates the modifier and carries extra state-coupling). This path exists because iOS 26 cannot float a system `.sheet`: the OS keeps a Liquid-Glass platter behind every `.sheet` that `presentationBackground(.clear)` only reveals (the background composites in front of the glass, not instead of it — a `.red` background fills solid, `.clear` shows the glass through). **Custom-overlay sheets via `SheetSurface`** (the onboarding sheets, Receive, AddContact, AddressEntry, OnchainTransfer, the QR-share sheet) wrap their content in the `SheetSurface` base (slim handle + `sheetSurface` card + 24pt corners + drop shadow) and add side (12pt) + bottom (`safeAreaInset + 12pt`) margins in their scrim/slide-up host so the card floats. Its `corners` parameter is `.all` (the floating default) or `.top` (square bottom, for a flush-docked card) — `.top` is no longer used by any product sheet now that all sheets float. **Docked system `.sheet` via `appSheetPresentation(detentHeight:interactiveDismissDisabled:)`** (the delete-confirm, CancelConfirm) — secondary confirmations nested *inside* another floating sheet, presented at the window level as docked sheets (`presentationBackground(sheetSurface)` + 24pt corners + hidden indicator + own `SheetDragHandle`); they stay docked because floating them would require hoisting their presentation out of the parent overlay. **Native-ExpoView-hosted sheets**: EditTag and PaymentLink draw their own all-corner `sheetSurface` card and float it (their host body draws the scrim + slide-up + side/bottom margins). ActivityTransactionDetail now wraps its content in `SheetSurface` and floats it as a bottom-anchored card over its own scrim — a slide-up driven by `onAppear` (it starts presented under Xcode Previews, gated on `XCODE_RUNNING_FOR_PREVIEWS`, since the snapshot precedes the entrance animation), drag- and scrim-dismissable, the same recipe as the QR-share / Receive-detail sheets — having dropped the earlier full-height, top-only-clipped card. Because a detail sheet's content is variable-length, it also **caps + scrolls**: the card hugs its content up to `capHeight` (= screen − top/bottom safe areas − 32pt), measured via a `ContentHeightKey` PreferenceKey + `.frame(height: min(content, cap))`; beyond the cap an inner `ScrollView` takes over. An optional `topAccessory` (the back button) hovers in a **blurred top overlay** (`ultraThinMaterial`, gradient-masked to fade to clear at its bottom edge) drawn *over* the `ScrollView` — not an opaque bar; the content is top-padded by `topInset` so it starts below the button and scrolls *underneath* the frosted strip, which keeps the button legible over whatever is behind it. The blur is **scroll-triggered** — its opacity is 0 at the top (a clean, blur-free resting state) and ramps to 1 over the first ~16pt of scroll, so it appears only once content actually flows under it. The inner scroll and the drag-to-dismiss are coordinated by sharing the **same UIKit pan**: a small `UIViewRepresentable` (`SheetScrollDismissBridge`) placed in the scroll content's background walks up to the backing `UIScrollView`, sets `bounces = false` (scoped to that one scroll view — no global side-effect), adds a target to the scroll view's *own* `panGestureRecognizer`, and KVO-observes `contentOffset`. This sidesteps SwiftUI's gesture-vs-scroll arbitration entirely (a `.simultaneousGesture` on a `ScrollView` is unreliable — the scroll swallows it). With bounce off, once `contentOffset.y <= 0` a further downward pull drives the sheet (jump-free, via a translation **anchor** captured at takeover) and dismisses past a distance threshold or a **projected-end** threshold (`translation + 0.5·velocity > 200`, reproducing SwiftUI's `predictedEndTranslation` so a normal flick dismisses); mid-content the same pan just scrolls. It works whether or not the content scrolls — the scroll view's own pan is inert when the content fits, so the bridge uses its own pan. The KVO offset also feeds the blur opacity. This whole cap/scroll/blur/handoff is a **reusable `ScrollableSheetBody<Content, TopAccessory>`** (in `Components/Modal/ConfirmationSheetParts.swift`, next to `SheetSurface` — kept there rather than a new file to avoid a `generate.rb`-induced preview wedge). Drop it inside a `SheetSurface`, bind the host's `dragOffset`, pass `onDismiss` (the host's `animateDismiss`) and an optional `topAccessory`; the host keeps owning the scrim + slide-up. It is used by `ActivityTransactionDetailSheet` (with a back-button accessory) and `AddContactSheet` (no accessory, via the `TopAccessory == EmptyView` convenience init — which also fixed AddContact's previously-unhandled inner-scroll/drag conflict and made its card hug short content instead of always filling 92%). Other floating sheets hug their content and don't need it; the `floatingSheet`-presented detail sheets would need their drag model reconciled first. The transaction-detail sheet was additionally restructured onto the **unified detail layout** shared with `ContactChatDetailSheet` / `WithdrawFunds.detailSheet` (frames 7585-9703 pending / 7585-9891 completed): a top-left back button, a kind-driven status pill ("Sent ↗" for send/withdraw and outgoing paylinks, "Received ↙" for receive/deposit, gold "Requested" for incoming requests), the signless amount (struck through on a cancelled/failed terminal), a gradient-bordered identity card ("Send to" / "Receive from" / "Request from" — tappable → `onShowContact` when a contact resolves; omitted for paylinks), a hairline Date / Fees / [Estimated time, bridges] / [Transaction ID + explorer glyph] / Status card (Status = amber spinner + ETA while pending → green "Completed" → pink "Failed"/"Cancelled"), a Token/Network card on bridge (deposit/withdrawal) kinds, and a kind-driven bottom action (cancel-reclaim / cancel-request / accept-decline / view-on-etherscan / in-flow remediation "Cancel transaction" pink capsule). The old title-header + hero-icon + info-table + multi-step L1↔L2 progress tracker were dropped — bridge progress now collapses to the single Status row (product decision, 2026-06-23) — and the sheet previously kept a bespoke `#0D0B17` + purple-radial-gradient surface, now homogenized onto `sheetSurface`, so no sheet is an exception any more. (The `ActivityTxDetailHeader` / `ActivityTxPaymentTracking` / progress-ring + per-stage status-pill components are now unused by the sheet, left as dead code pending cleanup.) **Sheet dismiss affordances are unified onto one back-button glyph** (product decision, 2026-06-29): every sheet's leading (top-left) affordance is the app-wide back arrow — a `GlassCircleButton` wrapping `BackArrowShape` (13×11.25, white) with accessibility label "Back" — replacing the previously-mixed close (×) icons, so all sheets read consistently even where the affordance dismisses the sheet rather than popping a step. `ConfirmationSheetHeader` correspondingly moved its glyph from a trailing × to a leading back arrow, flipping its consumers (the contact-profile, deposit-confirm, paylink-confirm, and ContactChat-legacy sheets) in lockstep; the hand-rolled top-left × buttons on `ContactChatDetailSheet` (unified), `ActivityTransactionDetailSheet`, and `WithdrawFunds.detailSheet` were swapped to the back arrow, and `ReceiveDetailSheet` (already a back arrow) had its stale "Close" label corrected to "Back". Full-screen pages where "back" is semantically wrong (onboarding/story welcome + verify screens, the QR scanner) keep their exit/close (×) affordance, and the dead `ActivityTxDetailHeader` is left untouched. New bottom sheets should use `floatingSheet`.

**Unclaimed-paylink detail + cancel-from-history (2026-06-26).** Tapping an outgoing "Sent via link" row in the transaction list opens `ActivityTransactionDetailSheet` in its paylink form (Figma 8233-7531), built by `buildPaylinkHistoryDetail` → the row's `paylink` carrier (`NativeSendFundsLinkSuccessDetail`, claim URL + suffix + lifecycle). Paylink-specific deltas off the unified layout: a centered **"Sent via link"** title alongside the ✕ (the only kind that carries a header title), the **"Sent ↗"** pill (not the old "Payment link" 🔗 chip), a restyled share block (`ActivityTxPaylinkShareSection` — underlined claim link + `icon-file-copy-line` glyph over an outline **Copy link** + gradient **Share** pair at h38, using the same Figma glyphs as the receive-money-link result; the earlier QR-overlay-on-tap was dropped here — the create-time `PaymentLinkSuccessStep` still surfaces the QR), a details card of **Date / Amount (signless) / Validation** (the bound email/zk recipient when protected; Note + Expiry-duration rows are omitted because neither is persisted on the paylink row — product decision, 2026-06-26), and a lifecycle-driven Status badge (a static gold "Pending" dot while awaiting claim → green "Claimed" → pink "Refunded", read from the paylink's `expirationStatus` rather than the create-tx's success state). The modal is currently **view-only** (Copy/Share + details + status) — no bottom action. **Cancel-from-history is HELD pending a contract change (decision 2026-06-26).** The full refund-from-history wiring is built but dormant: `PaylinkRefundController` (a controller that reconstructs the complete `PaylinkParams` from the stored claim URL via `PaylinkService.parsePaylinkUrl` — the same decrypt-from-backend path the claim flow uses, needing no extra persisted fields — then routes to `refundPaylink`/`refundPayment` off `params.paylinkType`, surfacing the refund prove as the sheet's "Cancelling link…" `inFlightStatusView` and dismissing at Mining), the `onCancelReclaim` bridge event, and the sheet's `cancelReclaim` "Cancel link" bottom action all exist but are not mounted/emitted. The block: the escrow only lets the sender reclaim when `now < from_claimable` (`refund_pre_claim`) or `now > until_claimable` (`refund_post_claim`), and the create flow sets `from_claimable = creation` — so a depositor can only reclaim an *unclaimed* link **after it expires**, never while it's still active (what the Figma's "Cancel link" depicts). The claim-window timestamps aren't persisted or carried in the link URL, so expiry isn't detectable client-side either. (The create-time `SendFundsLinkNative` "Cancel paylink" hardcodes `gracePeriod=true` and is affected by the same constraint.) Re-enabling once the contract supports cancelling an active link is a small documented diff (re-emit `bottomAction: "cancelReclaim"` in both `buildTxDetailDTO`s + route paylink rows to `PaylinkRefundController` + re-check `gracePeriod`) — see the header of `src/components/PaylinkRefundController.tsx`.

### 3.5 Backend services

| Service            | Port | Stack                      | Owns                                                                                                                                                                                                                                                                                    |
| ------------------ | ---- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `address-registry` | 8082 | Express                    | Serves `deployed-contracts.json` (read-only).                                                                                                                                                                                                                                           |
| `email-registry`   | 5010 | Express                    | `OidcKeyRegistry` maintenance — Apple+Google JWKS rotation via atomic per-issuer `set_issuer_jwks` (hourly `jwk-cron`, operator role, PasswordFPC pays sync txs), Mailgun webhook, prices cache. Deployment name kept `email-registry`; the contract it maintains is `OidcKeyRegistry`. |
| `fees`             | 5040 | Express + @aztec/pxe + sdk | FPC deployment, fee-juice bridge, App-Attest approval issuance, Android Play Integrity verification (`POST /attestation/android/verify-token`: local token decryption, verdict + nonce checks, Google-root pinning, attestation-CRL blacklist).                                          |
| `ens-gateway`      | 5030 | Express + Postgres         | CCIP-Read resolver, tag registry, App Attest attestation verification, SweepPoller. Can run TAG_RESOLVER_ONLY (skip stealth infra).                                                                                                                                                     |
| `bridge-relayer`   | 3457 | Express + Bun + Postgres   | Stealth deposit sweep (CREATE2 factory deploy + portal call), L2 claim, L1 withdraw.                                                                                                                                                                                                    |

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
- **Play Integrity / Key Attestation** — the Android analogs: Play Integrity is Google's app+device verdict token (server-decrypted); Key Attestation is the AndroidKeyStore certificate chain proving a key is hardware-resident (StrongBox/TEE), rooted in the Google Hardware Attestation Root.
- **Authwit** — Aztec authorization-witness; here, the per-tx authorization consumed by
  `entrypoint_with_intent`.
