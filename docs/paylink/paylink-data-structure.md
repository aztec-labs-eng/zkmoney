---
title: Payment Link Data Structure
---
# Payment Link Data Structure

The on-the-wire, at-rest, and on-chain data structures of a payment link, with a
focus on the **email** flavour and its JWKS-registry trust anchor.

> Companion to [`paylinks.md`](paylinks.md) (lifecycle + flavours),
> [`paylink-contracts.md`](paylink-contracts.md) (escrow/claim/refund mechanics),
> [`paylink-storage.md`](paylink-storage.md) (the encrypted blob backend), and
> [`zkjwt-proof-caching.md`](zkjwt-proof-caching.md) (on-device proof reuse).

**Status legend** — this doc describes a target design that is partly built:

- ✅ **Current** — in code today; file references given.
- 🟡 **Target** — agreed design, not yet implemented.

The email flavour **already** commits to `H(email)` today
(`EmailPaylinkProcessor.computeCommitmentHash` →
`packages/sdk/src/services/paylink/processors/EmailPaylinkProcessor.ts`). The
🟡 parts below are: the raw `email`, `jwksRegistry` pointer, and `aud`
allow-list in the payload, the extended on-chain commitment, the on-chain JWKS
registry, and the `email_verified` / key-membership / aud-allow-list checks at
claim.

---

## 1. The shareable URL

A link comes in two variants that carry the **same fields** (§2) but differ in
*where* the payload lives and how it's serialized:

- **Hosted** (`hosted`, ✅ today) — payload AES-encrypted and stored on the
  backend; the URL carries only a lookup hash + the AES key.
- **Inline** (`inline`, 🟡 target) — the whole payload rides in the URL fragment,
  CBOR-encoded; no backend, no AES.

### Hosted (URL-shortened) ✅

```
https://claim.zk.money/{hash}#{aesKey}
                         └ locate └ decrypt
```

| Part                  | Encoding                                                  | Sent to server?                                           |
| --------------------- | --------------------------------------------------------- | --------------------------------------------------------- |
| `{hash}` (path)       | base64url( SHA-256(ciphertext)[:14] ) — 14 bytes/112 bits | yes — it is the storage key                               |
| `{aesKey}` (fragment) | base64url( 16-byte AES-128 key )                          | **no** — fragments are never sent by the browser / client |

The AES key lives only in the URL fragment, so the [storage backend](paylink-storage.md)
sees nothing but the opaque ciphertext and its truncated-hash key.
`base64url` = standard base64 with `+`→`-`, `/`→`_`, and `=` padding stripped.

> Source: `generatePaymentLink` / `parsePaylinkUrl` in
> `packages/sdk/src/services/PaylinkService.ts`.

### Inline (self-contained) 🟡

```
https://claim.zk.money/#{blob}
                        └ decode ┘
```

`{blob} = base64url( <1-byte version> ‖ CBOR(payload fields) )` — the same fields
as §2, carried in the **fragment** so they never reach the server, its logs, or
referrer headers.

- **No AES layer.** With no backend and the data already in the URL, an
  encryption key would have to travel in the same URL — so it buys nothing. The
  unguessable `secret` inside the payload plus fragment placement *is* the
  protection.
- **CBOR, not JSON.** The body now rides in the URL, so size is first-class.
  Encode `Fr`s as raw 32-byte byte-strings (not hex); the `ciphertext: Fr[]`
  array dominates, so this roughly halves the blob before base64url. Never
  base64url-of-JSON (verbose × another 33%).
- **`base64url`** (URL-safe, no padding), matching `toBase64Url`.

> Trade-off: self-contained (no storage dependency) at the cost of a longer URL.
> Watch QR scannability — keep the blob under ~1–1.5 KB; the `ciphertext` array is
> the main lever, which is why raw-32-byte `Fr` packing matters.

---

## 2. The encrypted link payload

The payload is the JSON object below. It is `JSON.stringify`'d, AES-128-CBC
encrypted with the per-link key (random 16-byte IV prepended), base64-encoded,
and uploaded by truncated-hash. **Everything here is private to the link
holder** — the backend stores only ciphertext, so the raw `email` is safe to
include.

These are the `hosted` fields; the `inline` variant (§1) carries the **same set**
CBOR-encoded instead. A leading **`v` (schema version)** field is recommended for
both so the decoder can branch as the schema evolves — links are long-lived.

```jsonc
{
  // ── identity & escrow reconstruction (✅ current) ───────────────────
  "secret":        "<Fr>",        // deriveKeys seed for the escrow instance
  "initHash":      "<Fr>",        // escrow instance initialization hash
  "txHash":        "<string>",    // deposit tx hash (to fetch the offchain note)
  "paylinkType":   "paylinkEmail",
  "amount":        "<string>",    // u128 amount, decimal string
  "ciphertext":    ["<Fr>", …],   // offchain note ciphertext, for note reconstruction
  "commitmentHash":"<Fr>",        // the escrow note commitment — see §3

  // ── email flavour additions (🟡 target) ────────────────────────────
  "email":        "michael@digital.com.au", // raw, non-hashed recipient email
  "jwksRegistry": "<AztecAddress>",         // JWKS trust-anchor registry (§4)
  "validAuds":    ["<aud>", …]              // allowed OAuth client IDs (App IDs) — §3
}
```

| Field            | JSON type   | Status | Purpose                                                                                                                                               |
| ---------------- | ----------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `secret`         | string (Fr) | ✅      | Derives the escrow keys so the claimer can register the instance.                                                                                     |
| `initHash`       | string (Fr) | ✅      | Recomputes the escrow address.                                                                                                                        |
| `txHash`         | string      | ✅      | Locates the deposit tx whose offchain note funds the claim.                                                                                           |
| `paylinkType`    | string      | ✅      | `ContractName`; selects the processor/contract.                                                                                                       |
| `amount`         | string      | ✅      | Cross-check against the note's packed amount.                                                                                                         |
| `ciphertext`     | string[]    | ✅      | `PRIVATE_LOG_CIPHERTEXT_LEN` fields; reconstructs/consumes the note.                                                                                  |
| `commitmentHash` | string (Fr) | ✅      | The escrow `PaylinkNote.hash` (§3).                                                                                                                   |
| `email`          | string      | 🟡     | Lets the claimer's wallet know which account to sign in with and recompute `H(email)`; also for display.                                              |
| `jwksRegistry`   | string      | 🟡     | Address of the JWKS registry the claim must use as trust anchor. Also **committed** (§3) so it can't be swapped.                                      |
| `validAuds`      | string[]    | 🟡     | OAuth client IDs (App IDs) a claim's JWT `aud` must match one of — the wallet's own apps. Committed via `aud_commitment` (§3) so it can't be widened. |

> Serialized in `encryptPaylinkData` / `decryptPaylinkData`
> (`packages/sdk/src/services/PaylinkService.ts`). The TS in-memory shape is
> `PaylinkParams` in the same file. Note the JSON key is `commitmentHash`
> while the field is `commitment` in `PaylinkParams`.

---

## 3. On-chain escrow note & identity commitment

The escrow stores one immutable note; the struct is **flavour-agnostic and
unchanged** — only the `hash` commitment formula differs per flavour.

```noir
// packages/contracts/contracts/libs/paylink_note/src/lib.nr
struct PaylinkNote {
    identity_hash: Field,        // identity commitment — see formula below
    registry_address: Field,        // registry commitment — see formula below
    token_address: Field,
    sender_hash: Field, // Poseidon2::hash([sender], 1) — gates refunds to the creator
    data: Field,        // packed (amount: u128, from_claimable: u64, until_claimable: u64)
}
```

**Email flavour commitment:**

```
✅ current:
    hash = H(email)

🟡 target:
    hash = Poseidon2::hash([ H(email), jwks_registry, aud_commitment ], 3)

where
    H(email)       = Poseidon2( email_bytes padded to EMAIL_LEN = 64 )  // == pre_email_hash
    aud_commitment = Poseidon2([ H(aud_1), H(aud_2), …, H(aud_m) ])     // wallet's valid client IDs
```

`H(email)` is provider-agnostic on purpose: the sender does **not** know whether
the recipient will claim via Apple or Google, so the link does not pin a single
provider. It binds three things: `H(email)`, the **trust anchor** (the JWKS
registry that holds the valid keys), and an **allow-list of valid `aud`s** — the
wallet's own OAuth client IDs.

Binding the aud allow-list is a **security requirement, not an option**: without
it, a genuine `email_verified` JWT minted for that email by **any** third-party
OAuth app would satisfy the claim. An attacker who tricked the recipient into
signing into the attacker's app ("Sign in with Google", same email) could harvest
that token and drain the link. Restricting `aud` to the wallet's own apps closes
this. At claim, `execute_claim` asserts `note.hash ==` the recomputed commitment
and that the JWT's `aud` is one of the committed allow-list, so a claimer cannot
substitute a different email, a malicious registry, or a token minted for a
foreign app.

> `execute_claim` matches `note.hash` against the commitment in
> `packages/contracts/contracts/libs/paylink_note/src/lib.nr`; the email
> contract is `packages/contracts/contracts/paylink/paylink_email/src/main.nr`.

---

## 4. JWKS trust anchor: the JwksRegistry 🟡

Apple and Google publish their currently-valid signing keys (JWKS) at:

| Issuer (`iss`)                | JWKS URL                                     |
| ----------------------------- | -------------------------------------------- |
| `https://accounts.google.com` | `https://www.googleapis.com/oauth2/v3/certs` |
| `https://appleid.apple.com`   | `https://appleid.apple.com/auth/keys`        |

To verify a JWT on-chain we need those keys on-chain. The **JwksRegistry** is an
L2 registry contract holding per-issuer key sets as **epoch-scoped membership
mappings** — a claim proves a key is valid with a single lookup, no set reveal:

```
JwksRegistry                          // one address; its own update/access policy
  epoch:       Map<H(iss) → u64>                   // current key-set version
  valid:       Map<(H(iss), epoch, jwk_id) → bool> // membership, scoped to an epoch
  digest:      Map<H(iss) → Field>                 // H(canonical key set) — "changed?" check
  observed_at: Map<H(iss) → u64>                   // monotonic freshness (anti-rollback)
```

- `jwk_id = H(n, e)` is the per-key fingerprint — RSA modulus + exponent, the
  same value the circuit derives via `derive_JWK(public_key_limbs, …, e)`. `(n, e)`
  fully defines an RSA key; `kid` / `alg` / `use` are **not** committed (`kid` is
  an unauthenticated hint; `alg` / `use` are circuit policy).
- **Membership is pinned to the current epoch:** a claim checks
  `valid[(H(iss), epoch[H(iss)], jwk_id)]`, with `epoch` read from state — never
  supplied by the claimer. Bumping `epoch` orphans the entire previous key set in
  one write, so rotation/revocation needs no per-key cleanup (stale entries are
  harmless dead leaves).

> A paylink references this **one** registry address — no parent-registry +
> sub-id pair. It can still be implemented as a SubRegistry under a generic
> Registry contract; the paylink just needs the single addressable JwksRegistry.

### Update path (permissionless, Nitro-attested)

```
update(iss, [(n_1,e_1) … (n_k,e_k)], observed_at, nitro_attestation_doc)
```

Anyone may run a reference **AWS Nitro Enclave** (pinned to a known **PCR0**)
that fetches the live JWKS from the canonical URL for `iss` over its
enclave-pinned TLS, then signs `(iss, key_set, observed_at)` — where
`observed_at` is the provider response's own `Date` / `Cache-Control` age,
authentic because the fetch happened inside the enclave.

The JwksRegistry's update rule:

1. **PCR0 + attestation** — verify the doc chains to the AWS Nitro root and
   `PCR0` equals the pinned measurement (the keys came from the audited enclave).
2. **Anti-rollback** — require `observed_at > observed_at[H(iss)]`. Without this,
   anyone could replay a stale-but-valid attestation to reinstate a retired
   (possibly compromised) key — the main threat in a *permissionless* registry.
3. **Dedupe** — compute `d = H(canonical key set)`; reject if `d == digest[H(iss)]`
   (no change).
4. **Apply atomically** — `epoch[iss] += 1`; write `valid[(iss, epoch, H(n_i,e_i))]
   = true` for each new key; set `digest[iss] = d` and `observed_at[iss]`. One tx,
   so there's never a half-applied set.

Epoch gives ordering, `digest` the cheap change-check, and the signed
`observed_at` rollback resistance — all three are cheap, so use all three.
(Optional compare-and-swap: have the signed update carry `prev_digest` and reject
unless it equals the stored `digest`, foreclosing replayed forks.)

This makes the on-chain JWKS a trust-minimized mirror of the providers'
published keys, updatable by anyone running the audited enclave — no privileged
admin.

> Not yet in code. Today an off-chain cron
> (`packages/backend/email-registry/src/services/JWKSyncService.ts`) pushes keys
> to the flat `EmailRegistry` allowlist; the target replaces that trust model.

---

## 5. zkJWT circuit I/O

The standalone circuit lives at `packages/contracts/circuits/zkJWT`; its proof
is recursively verified inside `PaylinkEmail::claim`.

### Public outputs

```
✅ current:  [ caller, email_hash, pre_email_hash, aud_hash, iat, jwk_id ]

🟡 target:   [ caller, pre_email_hash, aud_hash, iat, iss_hash, jwk_id ]
```

| Output            | Meaning |
| ----------------- | ------- |
| `caller`          | Claimer's Aztec address; the contract asserts `== msg_sender` (binds the proof to one address via the JWT `nonce`). |
| `pre_email_hash`  | `H(email)` — folded into the §3 commitment. |
| `aud_hash`        | `H(aud)` of the JWT's `aud` claim; the contract asserts it is one of the committed allow-list (§3). See note below. |
| `iat`             | JWT issued-at; reserved for an optional freshness window. |
| `iss_hash` 🟡     | `H(iss)` — the issuer key into the JwksRegistry. |
| `jwk_id` 🟡       | `H(n, e)` of the RSA key that verified the signature; looked up in the JwksRegistry at the current epoch. |

### In-circuit assertions

| Assertion                                                                                                | Status |
| -------------------------------------------------------------------------------------------------------- | ------ |
| RSA-SHA256 signature valid over `header.payload` under `public_key`.                                     | ✅      |
| `iss ∈ {Google, Apple}` (canonical issuer byte strings).                                                 | ✅      |
| `nonce == Poseidon2(nonce_preimage, caller)` — binds the JWT to `caller`.                                | ✅      |
| **`email_verified == true`** present in the signed payload.                                              | 🟡     |
| Exposes `jwk_id = H(n,e)` of the key that verified the signature (membership is checked on-chain). | 🟡     |

The on-chain epoch lookup is what realizes *"iss must map to the JWKS used to
verify the signature"*: the contract requires `valid[(iss_hash, current epoch,
jwk_id)]`, so the key that verified the signature must be one the trust anchor
currently holds for that exact `iss`. Membership moved out of the circuit — the
circuit just proves *which* key it used.

### On-chain checks in `PaylinkEmail::claim`

| Check                                                                                     | Status |
| ----------------------------------------------------------------------------------------- | ------ |
| `caller == msg_sender`.                                                                   | ✅      |
| Recursive `verify_proof_with_type(vkey, proof, [public outputs], VKEY_HASH, …)`.          | ✅      |
| Claim window: `from_claimable ≤ now ≤ until_claimable`.                                   | ✅      |
| `note.hash == Poseidon2([pre_email_hash, jwks_registry, aud_commitment])` (§3).                           | 🟡     |
| `JwksRegistry(jwks_registry).valid[(iss_hash, epoch[iss_hash], jwk_id)]` is true — the trust-anchor lookup. | 🟡     |
| `aud_hash ∈` the revealed allow-list, which hashes to `aud_commitment` — blocks foreign-app tokens. | 🟡 |

> `aud` note: the JWT's `aud` is the OAuth client/app ID —
> `…apps.googleusercontent.com` for Google, a Services ID like `com.medium` for
> Apple. The link commits an **allow-list** of these (the wallet's own client
> IDs, one or more per provider), and the contract asserts the proof's `aud_hash`
> is in it. This is a security requirement: an unbound `aud` would let any
> third-party app's `email_verified` token for that email claim, so a recipient
> phished into signing into an attacker's app could have a valid token harvested.
> It's a **list**, not a single value, so either provider — and multiple client
> IDs / platforms — can still claim.

---

## 6. What binds to what (summary)

```
PAYMENT LINK                         ESCROW NOTE (on L2)                JWKS TRUST ANCHOR (on L2)
────────────                         ──────────────────                ─────────────────────────
url path     = H(ciphertext)[:14]
url fragment = AES key  ───────────► decrypts ─┐
                                               ▼
payload.commitmentHash ════════════► PaylinkNote.hash
payload.email          ──┐                     ║
payload.jwksRegistry   ──┤  H(email),          ║ = Poseidon2([H(email),
payload.validAuds      ──┘  jwksRegistry,      ║            jwks_registry,
                            aud_commitment ════╝            aud_commitment])

CLAIM:  zkJWT proof  ──►  pre_email_hash ──► must reproduce H(email) in note.hash
                          iss_hash + jwk_id ─► JwksRegistry.valid[(iss, epoch, jwk_id)]
                          aud_hash ────────► must be one of the committed validAuds
                          email_verified ──► asserted true in-circuit
```

The link commits the recipient (`H(email)`), the **trust anchor**
(`jwksRegistry`), and the **aud allow-list** (the wallet's OAuth client IDs); the
trust anchor holds the currently-valid keys per issuer; the proof ties a genuine,
email-verified, provider-signed JWT back to all three. Provider stays
unconstrained so either Apple or Google can claim — but `aud` must be one of the
allow-list, blocking tokens minted for a foreign app.

---

## 7. Status & key files

| Area | Status | Path |
| ---- | ------ | ---- |
| URL build/parse, payload encrypt/store | ✅ | `packages/sdk/src/services/PaylinkService.ts` |
| `H(email)` commitment | ✅ | `packages/sdk/src/services/paylink/processors/EmailPaylinkProcessor.ts` |
| Escrow note + `execute_claim` | ✅ | `packages/contracts/contracts/libs/paylink_note/src/lib.nr` |
| Email claim contract | ✅ | `packages/contracts/contracts/paylink/paylink_email/src/main.nr` |
| zkJWT circuit | ✅ | `packages/contracts/circuits/zkJWT/src/main.nr` |
| Raw `email`, `jwksRegistry`, `validAuds` in payload | 🟡 | `PaylinkParams` / `encryptPaylinkData` |
| Extended commitment (`+ jwksRegistry + aud_commitment`) | 🟡 | `EmailPaylinkProcessor` + `paylink_email/main.nr` |
| JwksRegistry (epoch-versioned) + permissionless Nitro update | 🟡 | new L2 contract |
| `email_verified` (circuit) + epoch key lookup + aud allow-list (claim) | 🟡 | `circuits/zkJWT` + `libs/jwt` + `paylink_email/main.nr` |
| Inline (self-contained) link variant — CBOR + base64url in fragment | 🟡 | `PaylinkService` (new serializer) |


# ToDo

For hosted payment links:
- Should support AES128 or AES256
- Variable truncation of H(encrypted_data) should be supported (when doing the integrity check client-side) to support different truncation lengths later, with perhaps a minimum length for security.

For Payment Link Data Structure:
- Remove `validAuds` and `jwksRegistry`: The validation logic can be baked in to the [Escrow Paylink Account](escrow-paylink-account.md)
- Consider renaming `payload.commitmentHash` to just `payload.commitment` (Simplifying)
- 

