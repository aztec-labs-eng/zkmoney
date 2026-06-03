# The zkJWT Circuit

Email paylinks let a recipient claim by proving they can sign in to the bound
email — without revealing the JWT on-chain or paying to verify RSA + SHA-256 +
JSON parsing in a contract. The **zkJWT circuit** does that verification off-chain
and emits a succinct UltraHonk proof; `PaylinkEmail.claim` only recursively
verifies the proof and reads its public outputs.

This doc is the trust-assumptions reference: **what the circuit constrains, what
it delegates to the on-chain registry, and what it does not check at all.**

For the proof's on-chain consumer see [`paylink-contracts.md`](paylink-contracts.md)
§5; for how the proof is cached and reused see
[`zkjwt-proof-caching.md`](zkjwt-proof-caching.md).

> Source of truth: `packages/contracts/circuits/zkJWT/src/main.nr` and the
> verification library `packages/contracts/contracts/libs/jwt/src/*`
> (`verifyJwt.nr`, `lib.nr`, `jwt_lib.nr`). Adapted from `shield-labs/zklogin`
> and `zkemail/noir-jwt`.

## 1. Interface

```noir
fn main(jwt: JWTInput, caller: Field)
    -> pub (Field, Field, Field, Field, Field, Field)
// returns (caller, email_hash, pre_email_hash, aud_hash, iat, jwk_id)
```

The six **public outputs** are exactly the `claim` arguments the contract
verifies the proof against. Their roles:

| Output           | Definition                                  | Consumed by                                              |
| ---------------- | ------------------------------------------- | -------------------------------------------------------- |
| `caller`         | the claimer's Aztec address (public input)  | contract asserts `caller == msg_sender`                  |
| `pre_email_hash` | `Poseidon2(email_bytes)`                     | **paylink note commitment** — matched against `note.hash`|
| `email_hash`     | `Poseidon2(sub_hash, pre_email_hash)`        | the `EmailRegistry` email→address key (registry use)     |
| `aud_hash`       | `Poseidon2(aud_bytes)`                       | on-chain **aud allowlist** check                         |
| `jwk_id`         | `Poseidon2(pubkey_limbs ++ redc ++ e)`       | on-chain **JWK allowlist** check                         |
| `iat`            | JWT issued-at (u64)                          | (intended) freshness check — see §4                      |

Note the two email hashes differ in purpose: **`pre_email_hash`** is what a
paylink commits to (the sender hashed the recipient's email the same way), while
**`email_hash`** additionally folds in `sub_hash` and is the registry's
account-binding key.

## 2. Inputs (witness)

`JWTInput` is entirely witness except `caller`:

| Field                                    | Meaning                                                        |
| ---------------------------------------- | ------------------------------------------------------------- |
| `header_and_payload: BoundedVec<u8>`     | the raw base64url `header.payload` — the bytes the RSA sig covers |
| `base64_decode_offset: u32`              | where the payload base64url starts (after the `.`)            |
| `signature_limbs: [u128; 18]`            | the RSA-2048 signature                                        |
| `public_key_limbs / redc_limbs: [u128; 18]` | the RSA modulus (+ Barrett reduction param)                |
| `public_key_e: u128`                     | the RSA exponent                                              |
| `nonce_preimage: Field`                  | random `r` such that `Poseidon2(r, caller)` equals the JWT `nonce` |

**The RSA public key is a witness, not a constant.** The circuit proves a token
was signed by *some* key and commits to that key as `jwk_id`; whether that key is
genuinely Google's/Apple's is decided on-chain (§4). Size bounds: header ≤ 256 B,
payload JSON ≤ 768 B, email ≤ 64 B, aud ≤ 128 B, sub ≤ 64 B.

## 3. What the circuit constrains

In `verify_jwt` order:

1. **Key commitment** — `jwk_id = Poseidon2(public_key_limbs ++ redc_limbs ++ e)`,
   exposed as a public output.
2. **Signature** — `verify_sha256_pkcs1v15(sha256(header_and_payload), signature, e=65537)`
   over RSA-2048 (`noir_rsa`). A bad signature aborts.
3. **Payload bound to signature** — the payload JSON is base64url-decoded *from
   `header_and_payload[offset..]` inside the circuit*. There is **no separate
   payload witness**, which closes the forge-the-claims attack (you cannot pair a
   real signed header with a doctored payload). A wrong `offset` decodes garbage
   and fails downstream asserts (covered by `tests/offsetAttacks.nr`).
4. **Issuer** — `iss` must equal the hardcoded `"https://accounts.google.com"` or
   `"https://appleid.apple.com"` byte arrays.
5. **Claim extraction** — `email`, `sub`, `aud`, `iat`, `nonce` are pulled with an
   extract-unconstrained-then-verify-in-circuit pattern (`string_search`): the
   value is located, the `"key":` is substring-matched, surrounding quotes and a
   trailing `,`/`}` delimiter are asserted, and every value byte is checked
   against the signed payload. `email` and `sub` additionally assert **no
   duplicate key** (anti duplicate-key injection); all three of `email`/`sub`/`aud`
   must be non-empty and `iat > 0`.
6. **Identity hashes** — `pre_email_hash = Poseidon2(email_bytes)`;
   `sub_hash = Poseidon2(sub_bytes)`; `email_hash = Poseidon2(sub_hash, pre_email_hash)`.
   Folding `sub` in binds the email to a specific provider account (prevents
   cross-provider squatting on the same address).
7. **Audience hash** — `aud_hash = Poseidon2(aud_bytes)`.
8. **Nonce binding** — the JWT `nonce` claim (decimal string) must equal
   `Poseidon2(nonce_preimage, caller)`. This binds the whole proof to the
   claimer's address, so a leaked JWT or proof cannot be claimed by anyone else.

## 4. What it delegates to the on-chain registry

The circuit proves *internal consistency* of a signed token; two facts it cannot
establish in isolation are pushed to the `EmailRegistry` allowlists that
`PaylinkEmail.claim` checks via `assert_aud_and_jwk_id`:

- **Is `jwk_id` a real, current provider key?** The circuit accepts *any* RSA key
  as a witness. Authenticity comes entirely from the on-chain **JWK allowlist**.
  A wrong or malicious key admitted there would allow forged claims — so JWK
  curation and rotation are load-bearing.
- **Is `aud` our OAuth client?** The circuit only extracts `aud`. The on-chain
  **aud allowlist** ensures the token was minted for the wallet's own OAuth
  client and not some third-party app the user also logged into.

The client mirrors both checks before reusing a cached proof to avoid a
reverting claim (see [`zkjwt-proof-caching.md`](zkjwt-proof-caching.md) §5).

## 5. What it does NOT check (anywhere)

These are genuine trust assumptions or hardening gaps, not delegations:

- **`email_verified`** — not checked. `get_claim_bool` exists but `verify_jwt`
  never calls it; the circuit trusts the provider only issues tokens for emails
  it has verified the user controls.
- **`exp` (expiry)** — not extracted or checked.
- **`iat` freshness** — extracted and exposed, but **not bounded on-chain**. The
  contract has a TODO to compare `iat` to the block timestamp; today nothing at
  consensus level stops a still-allowlisted JWT/proof from being replayed later.
  (The app enforces a 1-week TTL when reusing a *cached* proof, but that is a
  client convenience, not a circuit/contract guarantee.)
- **Duplicate keys on `iss` / `aud` / `nonce`** — only `email` and `sub` get the
  duplicate-key scan; the full `verify_no_duplicate_keys` pass is commented out.
  Low risk, since the payload is provider-signed and cannot be tampered with, but
  worth hardening.

## 6. Trust assumptions, summarised

1. **Provider integrity** — Google/Apple correctly bind `email`+`sub` to the real
   account holder and sign only legitimate tokens (and faithfully echo the OIDC
   `nonce`).
2. **Registry curation** — governance keeps the JWK and aud allowlists accurate
   and rotates JWKs; a bad entry breaks soundness (§4).
3. **Verifying-key pinning** — the contract's `VKEY_HASH` corresponds to the
   audited build of *this* circuit (see `paylink-contracts.md` §5 / §8).
4. **Cryptographic libraries** — soundness of `noir_rsa` (ZKPassport fork),
   `sha256`, `noir_base64`, `poseidon`, and `noir_string_search`.
5. **Replay window** — because `exp`/`iat` are not enforced on-chain, a captured
   proof remains usable as long as its `jwk_id`/`aud` stay allowlisted (mitigated
   client-side, not on-chain).

Minor note: the signature is always verified with `e = 65537` (hardcoded), while
the witness `public_key_e` only feeds `jwk_id`. For Google/Apple `e` is always
`65537`, so an inconsistent `e` simply yields a `jwk_id` that isn't allowlisted
and is rejected on-chain.

## 7. Off-chain proving

The witness is assembled client-side: the app fetches the provider JWKS
(`PublicKeyRegistry`), builds `JWTInput` from the ID token and the
`base64_decode_offset` (`prepareJwtFromProvider` in `packages/sdk/src/email/`),
and computes the nonce. `MobileZkJwtProver` (bb-rn.js) then generates the
UltraHonk proof on-device. See [`zkjwt-proof-caching.md`](zkjwt-proof-caching.md).

## 8. Key files

| Area                  | Path                                                              |
| --------------------- | ---------------------------------------------------------------- |
| Circuit entry (`bin`) | `packages/contracts/circuits/zkJWT/src/main.nr`                  |
| Verify orchestration  | `packages/contracts/contracts/libs/jwt/src/verifyJwt.nr`        |
| RSA + hashing helpers | `packages/contracts/contracts/libs/jwt/src/lib.nr`              |
| JSON claim extraction | `packages/contracts/contracts/libs/jwt/src/jwt_lib.nr`          |
| Offset-attack tests   | `packages/contracts/contracts/libs/jwt/src/tests/offsetAttacks.nr` |
| On-chain verifier     | `packages/contracts/contracts/paylink/paylink_email/src/main.nr`|
| Witness prep / prover | `packages/sdk/src/email/*`, `packages/mobile/wallet-mobile/src/platform/zkJwt/*` |
