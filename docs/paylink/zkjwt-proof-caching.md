---
title: zkJWT Proof Caching
---
# zkJWT Proof Caching

Claiming an **email paylink** means proving — in zero knowledge — that you signed in to the email
the link was bound to. That proof is an UltraHonk proof of a standalone
**[zkJWT circuit](../../packages/contracts/circuits/zkJWT)** (RSA + SHA-256 + JSON parse over the
Google/Apple ID token), and it is expensive to generate on the client. So the wallet **caches the proof
and reuses it**: one sign-in can settle many claims to the same identity, OAuth-free.

The catch is that a cached proof can silently go stale — Google/Apple rotate their signing keys, or
governance delists an OAuth client — and the on-chain `PaylinkEmail.claim` would then **revert** on
`assert_valid(h_iss, aud_hash, jwk_id, iat)`. That call also enforces a **14-day on-chain freshness
window** from the verified JWT `iat`. The wallet checks only its own one-week TTL (§4); the contract performs the
registry check.

For the contract side of that check see [paylink-contracts.md](paylink-contracts.md) §5. For
higher level architecture see [paylinks.md](paylinks.md).

## 1. What gets cached

**Web L1 withdrawals do not use this cache.** They call the storage-free `generateZkJwtProof` helper with `EthAddress.toField()` as the caller and a fresh nonce preimage. Google sign-in starts directly from the verification click. The returned proof stays in the active modal attempt's memory and is discarded on address/network/fragment changes, dismissal or completion. This path requires neither an account nor MSK access. The OAuth callback hands its token back over a `BroadcastChannel`; no persistent proof store is introduced.

L2 claims save the helper's proof in the account's `zkJwtProofs` store and reuse it.

The prover returns, and the store keeps, one proof per claim (`ZkJwtProof`):

```ts
{ proof: string[/* 458 */], vkey: string[/* 115 */], publicInputs: string[/* 7 */], metadata }
```

The contract uses these seven public inputs:

```
[ caller, email_hash, pre_email_hash, aud_hash, iat, jwk_id, h_iss ]
```

The claim service passes outputs 1–6 to their matching arguments. It asserts that output 0,
`caller`, equals the claiming account, which it passes as the contract's `recipient` argument.

`pre_email_hash`, the intermediate `sub_hash` used inside `email_hash`, `aud_hash`, and `h_iss` are packed Poseidon2 commitments: the JWT claim bytes are packed little-endian into 31-byte field chunks, the hash arity is fixed by the claim's max length (`iss`: 2 fields, `sub`/`email`: 3 fields, `aud`: 5 fields), and bytes at or beyond the actual claim length are ignored. This is a breaking cache/registry migration: bundles or allowlist rows created before packed hashing are intentionally not reusable.

Alongside the raw fields the store keeps decoded `metadata` (`ZkJwtProofMetadata`) so it can reason
about validity without re-parsing:


| Field           | Source                                | Used for                                     |
| --------------- | ------------------------------------- | -------------------------------------------- |
| `hashVersion`   | client constant                       | invalidates legacy byte-per-field caches     |
| `commitment`    | `public_inputs[2]` (`pre_email_hash`) | matches the paylink's note                   |
| `audHash`       | `public_inputs[3]`                    | the contract's registry check                |
| `iat`           | `public_inputs[4]`                    | freshness TTL                                |
| `jwkId`         | from JWK lookup at prove time         | the contract's registry check                |
| `issHash`       | `public_inputs[6]` (`h_iss`)          | the contract's issuer scope                  |
| `callerAddress` | the claiming account                  | caller binding (proofs are address-specific) |
| `cachedAt`      | wall clock at prove time              | cache TTL                                    |
| `provider`      | `google` or `apple`                   | which OAuth button to skip on reuse          |
| `email`         | decoded from the JWT                  | UI ("claim to alice@…")                      |


## 2. Cached proof is address-specific

Before the OAuth redirect the claimer generates a random `noncePreimage` and sends the provider an
OIDC `nonce`:

```
nonce = poseidon2(noncePreimage, callerAddress)   // PaylinkService.computeNonce
```

The provider signs that `nonce` into the ID token; the zkJWT circuit proves the token's `nonce`
equals `poseidon2(noncePreimage, callerAddress)` and exposes `caller` as a public output. On-chain,
`PaylinkEmail.claim` verifies that output as `recipient.to_field()` and protects `recipient` with
`#[authorize_once("recipient", "authwit_nonce")]`. Therefore, **the proof is cryptographically bound
to the address that signed in, and that address authorizes the payout.** A cached bundle is
only ever valid for its `callerAddress`. A leaked proof cannot be used by another account.

## 3. Where it lives

`zkJwtProofs` (`packages/front-core/src/engine/account/zkJwtProofs.ts`) is a persistent store in the account's namespace, `acct/zkJwtProofs/<id>`. Each record holds its save time and the proof sealed with `MskWebCryptoProvider`, under the MSK-derived `zkjwt-store` key, because the proof carries the user's email and Aztec address. Record ids are random, so no key names a commitment. The store keeps the newest 10 proofs. Version 1 opened empty: the older `@obsidion/zkjwt/*` keys are not read, and a lost proof costs one more sign-in. Version 2 removes those keys, with the issued connects and pending connect-backs older builds kept in the namespace.

## 4. Reuse validation

`find(sealer, caller, commitment)` opens each saved proof. It removes a proof that has an older `hashVersion` or public-input layout, or whose `iat` or save time is over one week old. It returns the proof whose `callerAddress` and `commitment` match. A proof the account's key cannot open fails the lookup and stays saved, so the claim fails before Google sign-in: a locked or wrong key must not erase the proofs. The wallet does not pre-check the registry; the on-chain `OidcKeyRegistry` checks the JWK, audience and freshness.

## 5. The claim flow

`obtainEmailClaimProof` in `emailClaim.ts` asks the store for a proof. A match skips OAuth. Otherwise the user signs in with a nonce of `poseidon2(preimage, address)`, the browser proves, the store saves the proof, and the claim submits it.

- Before the wallet starts an expensive fresh proof, `assertJwtEmailMatchesCommitment` hashes the ID token's email and compares it with the link's commitment. A wrong account throws `EmailMismatchError` immediately; the circuit also checks the match.
- It passes the plaintext link email as `login_hint` and as mismatch-error context. Apple is not supported on web because its email flow requires a server-side `form_post` callback.

## 6. Invalidation triggers at a glance


| Trigger                                  | Detected by                   | Result          |
| ---------------------------------------- | ----------------------------- | --------------- |
| Sign-in older than 1 week (`iat`)        | TTL check                     | removed, re-OAuth |
| Saved longer than 1 week (`cachedAt`)    | TTL check                     | removed, re-OAuth |
| Different claiming address               | `callerAddress` mismatch      | not reused      |
| Wrong paylink                            | `commitment` mismatch         | not reused      |
| Older hash version or input layout       | `hashVersion` / 7-input check | removed         |
| Provider key or OAuth client delisted    | the contract's registry check | the claim reverts |


## 7. Key files


| Area                 | Path                                                                          |
| -------------------- | ----------------------------------------------------------------------------- |
| Proof store          | `packages/front-core/src/engine/account/zkJwtProofs.ts`                               |
| Proof generation     | `packages/front-core/src/core/services/zkJwt/generateZkJwtProof.ts`           |
| Prover interface     | `packages/front-core/src/core/services/zkJwt/IZkJwtProver.ts`                 |
| Claim flow           | `packages/web-wallet/src/features/paylink/emailClaim.ts`                       |
| Registry allowlist   | `packages/sdk/src/services/oidc/OidcKeyRegistryService.ts`                         |
| Email claim service  | `packages/sdk/src/services/paylink/claim/claimServices/PaylinkEmailClaimService.ts` |
