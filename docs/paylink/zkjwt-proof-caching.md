---
title: zkJWT Proof Caching
---
# zkJWT Proof Caching

Claiming an **email paylink** means proving — in zero knowledge — that you signed in to the email
the link was bound to. That proof is an UltraHonk proof of a standalone
**[zkJWT circuit](../../packages/contracts/circuits/zkJWT)** (RSA + SHA-256 + JSON parse over the
Google/Apple ID token), and it is expensive to generate on a phone. So the app **caches the proof
and reuses it**: one sign-in can settle many claims to the same identity, OAuth-free.

The catch is that a cached proof can silently go stale — Google/Apple rotate their signing keys, or
governance delists an OAuth client — and the on-chain `PaylinkEmail.claim` would then **revert** on
`assert_valid(h_iss, aud_hash, jwk_id, iat)`. That call also enforces a **14-day on-chain freshness
window** from the verified JWT `iat`. Mobile checks cached JWK and audience values against the same
registry before submitting a claim transaction; the contract performs the final check.

For the contract side of that check see [paylink-contracts.md](paylink-contracts.md) §5. For
higher level architecture see [paylinks.md](paylinks.md).

## 1. What gets cached

**Web L1 withdrawals do not use this cache.** They call the storage-free `generateZkJwtProof` helper with `EthAddress.toField()` as the caller and a fresh nonce preimage. Google sign-in starts directly from the verification click. The returned proof stays in the active modal attempt's memory and is discarded on address/network/fragment changes, dismissal or completion. This path requires neither an account nor MSK access. The existing OAuth callback's transient localStorage token relay is unchanged; no new persistent proof store is introduced.

`ZkJwtService` wraps the same generation helper with the existing encrypted storage and reuse checks for L2 claims. `ZkJwtStorage` continues to reject unencrypted adapters.

The prover returns, and the cache stores, one bundle per proof (`ZkJwtStorage.ProofBundle`):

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

Alongside the raw fields the cache keeps decoded `metadata` (`ZkJwtCacheMetadata`) so it can reason
about validity without re-parsing:


| Field           | Source                                | Used for                                     |
| --------------- | ------------------------------------- | -------------------------------------------- |
| `hashVersion`   | client constant                       | invalidates legacy byte-per-field caches     |
| `commitment`    | `public_inputs[2]` (`pre_email_hash`) | **cache key** — matches the paylink's note   |
| `audHash`       | `public_inputs[3]`                    | registry re-check (`isAudAllowed`)           |
| `iat`           | `public_inputs[4]`                    | freshness TTL                                |
| `jwkId`         | from JWK lookup at prove time         | registry re-check (`isValidJwk`)             |
| `issHash`       | `public_inputs[6]` (`h_iss`)          | issuer scope for `isValidJwk`; layout marker |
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

`ZkJwtStorage` persists through an `EncryptedStorageAdapter` over an `IStorageAdapter` (AsyncStorage
on mobile, localStorage on web):

- `@obsidion/zkjwt/state` — the service state (`idle` / `proving` / `cached` / `error`).
- `@obsidion/zkjwt/proof-cache` — a `Record<commitment, ProofBundle>`.

The cache is **keyed by `commitment` (`pre_email_hash`)**, holds at most `MAX_CACHED_PROOFS = 10`,
and evicts the oldest by `cachedAt` when full. So a user who has signed in once can hold valid
proofs for several different email paylinks at the same time.

The constructor calls `EncryptedStorageAdapter.isEncrypted` and throws if the adapter is not
encrypted because each bundle stores the user's plaintext email and Aztec address. Mobile
initializes the cache with an MSK-derived encrypted adapter at boot. The web claim code uses an
`EncryptedStorageAdapter` with `MskWebCryptoProvider`.

## 4. Reuse validation

`lookupCachedZkProof(caller, commitment)` is the gate the claim path goes through; `getCachedZkProof` is the same lookup reduced to the proof or `null`. It loads the bundle for that commitment, rejects it if `metadata.callerAddress` differs, then runs `classifyBundle`. The outcome is one of:

| Outcome | Meaning | Bundle |
| --- | --- | --- |
| `hit` | passes every check; hand the proof to the claim path | kept |
| `missing` | nothing stored under this commitment | — |
| `unreadable` | the store could not be read or decrypted (a pre-encryption blob, a rotated key, tampering); `ZkJwtStorage` scrubs the value | scrubbed |
| `other-caller` | cached for another claiming address | kept for that caller |
| `invalid` (with a reason) | a durable check failed | evicted |
| `unverifiable` | the registry pre-check hit a transient RPC error | kept, retry later |

None of the misses says anything about which account signed in: a miss means "no reusable proof here", and the only wrong-account signal in the flow is the pre-proving `assertJwtEmailMatchesCommitment` guard (§5).

`classifyBundle` checks, in order:

1. **Legacy bundle** with the wrong `hashVersion`, a non-7-field public-input layout, or missing `issHash`/`audHash` → invalid.
2. **Local freshness** — either `iat` older than one week or `cachedAt` older than one week → invalid.
3. **Optional registry pre-check** — when a registry dependency is present,
   `isValidJwk(jwkId, issHash)` and `isAudAllowed(audHash)` run concurrently with
   `Promise.allSettled`:
   - either resolves `false` → invalid (the signing key or OAuth client is no longer allowlisted; an
     on-chain claim would revert).
   - either rejects (RPC hiccup) → transient error; the bundle is retained so a flaky node does not
     wipe a good cache.

`pruneExpiredProofs()` applies the same `classifyBundle` across every cached bundle (ignoring caller) to garbage-collect durably-invalid entries.

## 5. The claim flow in the apps

`ClaimPaylinkNative` ties it together. On paste it parses the link and asks for a cached proof; if
one is valid the user gets a one-tap claim with no OAuth at all, otherwise sign-in produces a fresh
proof that is itself cached for next time.

```mermaid
sequenceDiagram
  participant U as User
  participant App as ClaimPaylinkNative
  participant Svc as ZkJwtService
  participant Reg as On-chain OidcKeyRegistry
  participant C as PaylinkEmail escrow

  U->>App: paste paylink URL
  App->>Svc: matchProofForPaylink caller, commitment
  Svc->>Reg: isValidJwk and isAudAllowed
  Reg-->>Svc: allowlisted
  Note over App,Svc: valid cached proof, cached-claim shortcut appears, no OAuth
  Note over U,App: on cache miss the user signs in instead
  U->>App: OAuth with nonce poseidon2 of preimage and address
  App->>Svc: proveInBackground jwt, provider, noncePreimage, caller
  Svc-->>App: proof cached under commitment
  App->>Svc: getCachedZkProof caller, commitment
  Svc-->>App: vkey, proof, public_inputs
  App->>C: claim with proof
  C->>Reg: assert_valid(h_iss, aud_hash, jwk_id, iat)
  C-->>U: funds released
```



- `matchProofForPaylink` only returns a proof for `paylinkEmail` links that carry a `commitment`;
older links without one fall straight through to the OAuth path.
- The cached path (`onClaimCached`) calls `claimZkPayment` with the stored bundle and skips OAuth
entirely. Mobile's fresh path proves through `proveInBackground`, reloads the bundle via
`getCachedZkProof`, then calls `claimZkPayment`.
- Before either mobile or web starts an expensive fresh proof,
  `assertJwtEmailMatchesCommitment` hashes the ID token's email and compares it with the link's
  commitment. A wrong account throws `EmailMismatchError` immediately; the circuit also checks the
  match.
- Web claims use `packages/web-wallet/src/features/paylink/emailClaim.ts`. This code creates its own
  encrypted localStorage adapter, passes it to `ZkJwtStorage`, and passes that storage to
  `ZkJwtService`. It obtains a Google ID token and creates the proof in the browser through
  `ZkJwtService.prove`, which resolves with the fresh bundle and persists it on the way. The claim
  submits that bundle after checking its `caller` and `pre_email_hash` outputs against the claiming
  address and the link; it never reads the cache back for the proof it just made. A cache write the
  store refuses is logged and leaves nothing to reuse, but the claim still has its proof. It passes
  the plaintext link email as `login_hint` and as mismatch-error context. Apple is a
  mobile-only path because its email flow requires a server-side `form_post` callback.
- Errors the web claim raises after the guard (a proof whose outputs disagree with the link or the
  account, a prover failure, a refused store) are not `EmailMismatchError`: the guard is the one
  check whose failure is the user's account choice.
- The component also threads proving progress, in-flight cancel, and crash recovery around these
calls; those concerns are out of scope here.

The client cache TTL is one week for both `iat` and `cachedAt`, less than the contract's 14-day
maximum. The web claim code does not pass an allowlist checker to `ZkJwtService`; a cached
web proof passes the local TTL/address/commitment checks. The on-chain `OidcKeyRegistry` checks the
JWK, audience, and freshness.

## 6. Invalidation triggers at a glance


| Trigger                                  | Detected by                  | Result          |
| ---------------------------------------- | ---------------------------- | --------------- |
| Provider rotates signing keys (`jwk_id`) | `isValidJwk` returns false   | evict, re-OAuth |
| OAuth client (`aud`) delisted            | `isAudAllowed` returns false | evict, re-OAuth |
| Sign-in older than 1 week (`iat`)        | TTL check                    | evict, re-OAuth |
| Cached longer than 1 week (`cachedAt`)   | TTL check                    | evict, re-OAuth |
| Different claiming address               | `callerAddress` mismatch     | not reused      |
| Wrong paylink                            | commitment is the cache key  | not found       |
| Legacy byte-per-field hash bundle        | `hashVersion` / 7-input check | evict           |
| Legacy bundle without `issHash`/`audHash` | presence check               | evict           |
| Registry RPC error                       | `allSettled` rejection       | retained, retry |
| Store unreadable (decrypt/parse failure) | `ZkJwtStorage.lookupProof`   | scrubbed, re-OAuth |

### Cache misses after a fresh prove (ULT-1068)

A web claim that signed in with the right account, proved, and then could not read the proof back
was reported as "Email mismatch". The read after the write was inspected and exercised with the real
service, storage, encrypted adapter and WebCrypto provider (Google and the circuit mocked): it is
deterministic and succeeds, so the miss is not a read-before-write race and not a key-format
mismatch (both the link's `commitment` and the prover's `pre_email_hash` are `Fr.toString()`). The
remaining sources of a `null` are environmental and were not reproduced live: an unreadable store
(decrypt failure scrubbed to `null`), a `localStorage` write the browser refuses, the session
pointer (`webwallet.storageId`) moving between the write and the read so the adapter reads another
namespace, and a device clock a week or more ahead making the fresh proof fail the local `iat`
check. Since the claim now submits the bundle it generated, none of these can cost a claim its
proof; they only cost the later reuse, and the lookup outcome above names which one it was.


## 7. Key files


| Area                 | Path                                                                          |
| -------------------- | ----------------------------------------------------------------------------- |
| Service + state      | `packages/front-core/src/core/services/zkJwt/ZkJwtService.ts`                 |
| Cache storage        | `packages/front-core/src/core/services/zkJwt/ZkJwtStorage.ts`                 |
| Prover interface     | `packages/front-core/src/core/services/zkJwt/IZkJwtProver.ts`                 |
| Registry-check iface | `packages/front-core/src/core/services/zkJwt/IZkJwtRegistryCheck.ts`          |
| Mobile wiring        | `packages/mobile/wallet-mobile/src/platform/zkJwt/createZkJwtService.ts`      |
| On-device prover     | `packages/mobile/wallet-mobile/src/platform/zkJwt/MobileZkJwtProver.ts`       |
| Claim UI + flow      | `packages/mobile/wallet-mobile/src/components/ClaimPaylinkNative.tsx`         |
| Web claim surface    | `packages/web-wallet/src/features/paylink/emailClaim.ts`                       |
| Registry allowlist   | `packages/sdk/src/services/OidcKeyRegistryService.ts`                         |
| Email claim service  | `packages/sdk/src/services/paylink/claimServices/PaylinkEmailClaimService.ts` |
