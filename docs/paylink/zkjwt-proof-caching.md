# zkJWT Proof Caching

Claiming an **email paylink** means proving — in zero knowledge — that you
signed in to the email the link was bound to. That proof is a UltraHonk proof of
a standalone **[zkJWT circuit](zkjwt-circuit.md)** (RSA + SHA-256 + JSON parse
over the Google/Apple ID token), and it is expensive to generate on a phone. So the app **caches the
proof and reuses it**: one sign-in can settle many claims to the same identity,
OAuth-free.

The catch is that a cached proof can silently go stale — Google/Apple rotate
their signing keys, or governance delists an OAuth client — and the on-chain
`PaylinkEmail.claim` would then **revert** on `assert_aud_and_jwk_id`. The
caching layer's real job is therefore to **re-validate a cached proof against the
same registry the contract checks, before spending a claim transaction on it.**

For the contract side of that check see
[`paylink-contracts.md`](paylink-contracts.md) §5. For the link/storage/refund
big picture see [`paylinks.md`](paylinks.md).

> Source of truth: `packages/front-core/src/core/services/zkJwt/*`
> (`ZkJwtService`, `ZkJwtStorage`, the `IZkJwtProver` / `IZkJwtRegistryCheck`
> interfaces), wired on mobile by
> `packages/mobile/wallet-mobile/src/platform/zkJwt/*` and consumed by
> `packages/mobile/wallet-mobile/src/components/ClaimPaylinkNative.tsx`.
> Reuse validation calls `EmailRegistryService` in `packages/sdk`.

## 1. What gets cached

The prover returns, and the cache stores, one bundle per proof
(`ZkJwtStorage.ProofBundle`):

```ts
{ proof: string[/* 500 */], vkey: string[/* 115 */], publicInputs: string[/* 6 */], metadata }
```

The six public inputs are the bridge to the contract — they become the `claim`
arguments verbatim:

```
[ caller, email_hash, pre_email_hash, aud_hash, iat, jwk_id ]
```

Alongside the raw fields the cache keeps decoded `metadata`
(`ZkJwtCacheMetadata`) so it can reason about validity without re-parsing:

| Field           | Source                       | Used for                                       |
| --------------- | ---------------------------- | ---------------------------------------------- |
| `commitment`    | `public_inputs[2]` (`pre_email_hash`) | **cache key** — matches the paylink's note |
| `audHash`       | `public_inputs[3]`           | registry re-check (`isAudAllowed`)             |
| `iat`           | `public_inputs[4]`           | freshness TTL                                  |
| `jwkId`         | from JWK lookup at prove time| registry re-check (`isValidJwk`)               |
| `callerAddress` | the claiming account         | caller binding (proofs are address-specific)   |
| `cachedAt`      | wall clock at prove time     | cache TTL                                      |
| `provider`      | `google` or `apple`          | which OAuth button to skip on reuse            |
| `email`         | decoded from the JWT         | UI ("claim to alice@…")                        |

## 2. Why a cached proof is address-specific

Before the OAuth redirect the claimer generates a random `noncePreimage` and
sends the provider an OIDC `nonce`:

```
nonce = poseidon2(noncePreimage, callerAddress)   // PaylinkService.computeNonce
```

The provider signs that `nonce` into the ID token; the zkJWT circuit proves the
token's `nonce` equals `poseidon2(noncePreimage, callerAddress)` and exposes
`caller` as a public output. On-chain, `PaylinkEmail.claim` then asserts
`caller == msg_sender`. The net effect: **the proof is cryptographically bound to
the address that signed in.** A cached bundle is only ever valid for its
`callerAddress`, which is why the cache key alone (the commitment) is not enough
to reuse it.

## 3. Where it lives

`ZkJwtStorage` persists through an `IStorageAdapter` (AsyncStorage on mobile):

- `@obsidion/zkjwt/state` — the service state (`idle` / `proving` / `cached` / `error`).
- `@obsidion/zkjwt/proof-cache` — a `Record<commitment, ProofBundle>`.

The cache is **keyed by `commitment` (`pre_email_hash`)**, holds at most
`MAX_CACHED_PROOFS = 10`, and evicts the oldest by `cachedAt` when full. So a
user who has signed in once can hold valid proofs for several different email
paylinks at the same time.

## 4. The service and its state machine

`ZkJwtService` (front-core) owns proving and reuse. On mobile it is assembled by
`createZkJwtService`, which injects the on-device prover (`MobileZkJwtProver` →
bb-rn.js), the AsyncStorage-backed `ZkJwtStorage`, and — crucially — a registry
gate adapted from the SDK's `EmailRegistryService`:

```ts
createZkJwtService({
  registry: {
    isValidJwk: (jwkId) => emailRegistryService.isValidJwk(jwkId, account),
    isAudAllowed: (audHash) => emailRegistryService.isAudAllowed(audHash, account),
  },
})
```

State transitions: `idle → proving → cached`, or `→ error`.

- `proveInBackground(jwt, provider, noncePreimage, caller)` kicks off proving and
  returns immediately; it is idempotent (a second call while `proving` is a
  no-op). On success it writes the bundle and flips to `cached`.
- `checkAndRecoverProving()` runs on mount — if the app died mid-prove the state
  is stuck at `proving`, so it is reset to `idle` (crash recovery).

## 5. Reuse validation — the important part

`getCachedZkProof(caller, commitment)` is the gate the claim path goes through.
It loads the bundle for that commitment, rejects it if `metadata.callerAddress`
differs, then runs `classifyBundle`, which returns one of three verdicts:

- **valid** → hand the proof to the claim path.
- **invalid** → evict the bundle and fall back to OAuth + a fresh proof.
- **transient error** → keep the bundle, return nothing for now, retry next time.

`classifyBundle` checks, in order:

1. **Legacy bundle** missing `audHash` → invalid.
2. **`iat` TTL** — `now - iat > 1 week` → invalid (the underlying sign-in is too old).
3. **`cachedAt` TTL** — `now - cachedAt > 1 week` → invalid.
4. **Registry pre-check** — `isValidJwk(jwkId)` and `isAudAllowed(audHash)` run
   concurrently (`Promise.allSettled`):
   - either resolves `false` → invalid (the signing key or OAuth client is no
     longer allowlisted; an on-chain claim *would* revert).
   - either *rejects* (RPC hiccup) → transient error; the bundle is retained so a
     flaky node does not wipe a good cache.

`pruneExpiredProofs()` applies the same `classifyBundle` across every cached
bundle (ignoring caller) to garbage-collect durably-invalid entries; evicting the
last proof flips the service back to `idle` so the UI's cached-claim shortcut
disappears.

This client-side check is a deliberate **mirror of the contract's
`assert_aud_and_jwk_id`** — it spends a cheap simulated registry read to avoid
spending a doomed claim transaction.

## 6. The claim flow in the app

`ClaimPaylinkNative` ties it together. On paste it parses the link and asks for a
cached proof; if one is valid the user gets a one-tap claim with no OAuth at all,
otherwise sign-in produces a fresh proof that is itself cached for next time.

```mermaid
sequenceDiagram
  participant U as User
  participant App as ClaimPaylinkNative
  participant Svc as ZkJwtService
  participant Reg as EmailRegistry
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
  C->>Reg: assert_aud_and_jwk_id
  C-->>U: funds released
```

- `matchProofForPaylink` only returns a proof for `paylinkEmail` links that carry
  a `commitment`; older links without one fall straight through to the OAuth
  path.
- The cached path (`onClaimCached`) calls `claimZkPayment` with the stored bundle
  and skips OAuth entirely. The fresh path proves first, reloads the bundle via
  `getCachedZkProof`, then calls `claimZkPayment`.
- The component also threads proving progress, in-flight cancel, and crash
  recovery around these calls; those concerns are out of scope here.

## 7. Invalidation triggers at a glance

| Trigger                                   | Detected by                          | Result               |
| ----------------------------------------- | ------------------------------------ | -------------------- |
| Provider rotates signing keys (`jwk_id`)  | `isValidJwk` returns false           | evict, re-OAuth      |
| OAuth client (`aud`) delisted             | `isAudAllowed` returns false         | evict, re-OAuth      |
| Sign-in older than 1 week (`iat`)         | TTL check                            | evict, re-OAuth      |
| Cached longer than 1 week (`cachedAt`)    | TTL check                            | evict, re-OAuth      |
| Different claiming address                | `callerAddress` mismatch             | not reused           |
| Wrong paylink                             | commitment is the cache key          | not found            |
| Legacy bundle without `audHash`           | presence check                       | evict                |
| Registry RPC error                        | `allSettled` rejection               | retained, retry      |

## 8. Key files

| Area                  | Path                                                                          |
| --------------------- | ----------------------------------------------------------------------------- |
| Service + state       | `packages/front-core/src/core/services/zkJwt/ZkJwtService.ts`                 |
| Cache storage         | `packages/front-core/src/core/services/zkJwt/ZkJwtStorage.ts`                 |
| Prover interface      | `packages/front-core/src/core/services/zkJwt/IZkJwtProver.ts`                 |
| Registry-check iface  | `packages/front-core/src/core/services/zkJwt/IZkJwtRegistryCheck.ts`          |
| Mobile wiring         | `packages/mobile/wallet-mobile/src/platform/zkJwt/createZkJwtService.ts`      |
| On-device prover      | `packages/mobile/wallet-mobile/src/platform/zkJwt/MobileZkJwtProver.ts`       |
| Claim UI + flow       | `packages/mobile/wallet-mobile/src/components/ClaimPaylinkNative.tsx`         |
| Registry allowlist    | `packages/sdk/src/services/EmailRegistryService.ts`                           |
| Email claim service   | `packages/sdk/src/services/paylink/claimServices/PaylinkEmailClaimService.ts` |
