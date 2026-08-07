---
title: Payment Links
---

# Payment Links

A payment link (or paylink) is a shareable URL that lets a recipient discover an escrow contract on
Aztec and claim its funds if they satisfy the escrow's condition. The link carries the full
reconstruction payload inline (no backend); the funds live in a freshly-deployed per-link escrow
contract on L2.

> See: `packages/sdk/src/services/PaylinkService.ts` + `packages/sdk/src/services/paylink/*` and the
> Noir contracts under `packages/contracts/contracts/paylink/*`.
>
> **Deep dives:** [`paylink-contracts.md`](paylink-contracts.md) — on-chain escrow, claim, and
> refund mechanics; [`zkjwt-proof-caching.md`](zkjwt-proof-caching.md) — how the email zkJWT proof
> is cached and reuse-validated on-device (its standalone circuit lives under
> `packages/contracts/circuits/zkJWT`).

## 1. Flavours

There are **two**. Both share the same shape and lifecycle; they differ only in how the recipient
proves they are allowed to claim.

| Flavour         | Contract        | Identity bound | Claim proof                        | Registry                |
| --------------- | --------------- | -------------- | ---------------------------------- | ----------------------- |
| `paylinkDirect` | `PaylinkDirect` | none (bearer)  | none — anyone with the link claims | no                      |
| `paylinkEmail`  | `PaylinkEmail`  | email address  | zkJWT (Google / Apple sign-in)     | yes — `OidcKeyRegistry` |

Flavours are keyed by `ContractName` (`DEFAULT_CONTRACTS.paylink{Direct,Email}`).
`PaylinkProcessorFactory` maps each to its processor (`DirectPaylinkProcessor`,
`EmailPaylinkProcessor`).

> The email flavour relies on a zkJWT proof that can be
> [cached and reused](zkjwt-proof-caching.md), reducing repeat-verification cost.

## 2. Lifecycle

1. **Create** — the sender commits to the recipient identity, deploys the escrow, and funds it in a
   single tx. The deposit emits an off-chain note.
2. **Share** — the reconstruction payload is encoded inline into the link fragment (plaintext CBOR,
   no backend; see §5).
3. **Claim** — the recipient decodes the link, recreates the contract address, and submits the
   flavour-specific proof. The contract checks the proof against the committed identity and
   transfers the funds.
4. **Refund** — the original sender can reclaim the funds before the claim window opens
   (`refund_pre_claim`) or after it closes (`refund_post_claim`).

## 3. Escrow note

Each escrow stores a single `SinglePrivateImmutable` note:

```noir
struct PaylinkNote {
    hash: Field,        // commitment to recipient identity (email/name/username hash; 0 for direct)
    sender_hash: Field, // Poseidon2::hash([sender], 1) — gates refunds to the original creator
    data: Field,        // packed (amount: u128, from_claimable: u64, until_claimable: u64)
}
```

## 4. Creation

`PaylinkService.createPaylinkContract(args, flavor)` computes the identity commitment, instantiates
the escrow, authorizes the funding transfer, and submits the deposit.

- Both contracts are initializerless: their registered instance has `initHash = 0`, so the escrow
  address is a pure function of the key material. Deposit params are ordinary private calldata to
  `deposit(...)`; after constructing every deposit effect, that function manually emits the
  one-time private initialization nullifier. Claim, refund and note-sync entrypoints explicitly
  assert initialization. `amount`/`token`/funder are transitively bound by the funding pull's
  authwit; the claim window only shapes the creator's own note.
- The escrow's `secret` and `taggingSecret` are derived from the creator's master secret and a
  `(day, n)` nonce, under separate frozen domain separators (`deriveDeterministicPaylinkKeys`).
  `n` is the first free slot that day, probed via the candidate address's initialization nullifier
  and the local PXE; two devices racing the same slot revert on the duplicate init nullifier and
  the retry lands on `n + 1`. Creation requires a master secret (or bring-your-own `paylinkKeys`).
- The funding transfer (`sender → escrow`) rides on an **auth witness** built for the bound token;
  `deposit` performs the private-to-private transfer internally
  (`AssertedToken::transfer_private_to_private(sender, paylink, amount)`), and nullifies the
  sender's notes as part of the deposit.

## 5. Link & encoding

The reconstruction payload rides inline in the URL fragment — there is no backend.

- **Plaintext CBOR, no encryption** — the fragment is an integer-keyed CBOR map of
  `{secret, initHash, txHash, paylinkType, amount, commitment?, taggingPublicKey?}`,
  base64url-encoded (`packages/sdk/src/services/paylink/paylinkInlineCodec.ts`). The link is a
  bearer secret, so an encryption layer added no protection. `taggingPublicKey` is included only
  when the paylink's tagging key is derived from a separate tagging secret; it carries just the
  master tagging public key, since the other master public keys are reconstructed from `secret`.
- **Fragment-only** — the payload sits in the URL **fragment** (`#…`), which is never sent to a
  host, keeping it out of request logs and `Referer` headers.
- **Fail-closed decode** — a hard ≤512-byte cap is enforced before CBOR decode; malformed,
  oversized, or out-of-range input throws a single opaque error.

```
https://paylink.zk.money/claim#<base64url-cbor>
                               └ decode → reconstruct ┘
```

`parsePaylinkUrl` reads the fragment and calls `decodePaylinkInline` — no network, no decryption.
Balance, token, and claim window are read from the on-chain note at claim time.

## 6. Claiming

The recipient app decrypts the link, generates the appropriate proof, and passes it into the
contract:

- **`paylinkDirect`** — no proof; bearer claim.
- **`paylinkEmail`** — zkJWT derived from a Google/Apple sign-in; verified against the committed
  packed email hash and issuer-scoped `OidcKeyRegistry`.

Claim status is derived from the paylink note's nullifier: read the deposit tx's first note hash,
derive the app nullifier, silo it, and query the nullifier tree — present ⇒ claimed.

Per-flavour claim orchestration lives in
`paylink/claimServices/Paylink{Direct,Email}ClaimService.ts`, with shared submit
helpers in `paylinkClaimSubmit.ts` / `paylinkDepositSubmit.ts`.

## 7. Known gaps & caveats

- **`PaylinkEmail` does not yet enforce a freshness window on the JWT's `iat`** (open product
  decision). Email/JWT commitments use the packed-hash migration described in
  [`zkjwt-proof-caching.md`](zkjwt-proof-caching.md), so old email links and cached proofs are not
  compatible.
- **A creator can recover from the master secret alone.** `PaylinkService.recoverPaylinks` scans
  the `(day, n)` grid, probes each candidate address's private initialization nullifier (public
  tree data), reads the deposit `txHash` from the hit block's tx effects, and returns everything
  `refundPaylink` needs — no link, no local state. Paylinks created before the nonce derivation
  landed have random secrets and are refundable only from the local paylink row or link.

## 8. Key files

| Area                 | Path                                                                           |
| -------------------- | ------------------------------------------------------------------------------ |
| Service              | `packages/sdk/src/services/PaylinkService.ts`                                  |
| Processor factory    | `packages/sdk/src/services/paylink/PaylinkProcessorFactory.ts`                 |
| Processors           | `packages/sdk/src/services/paylink/processors/*PaylinkProcessor.ts`            |
| Claim services       | `packages/sdk/src/services/paylink/claimServices/Paylink*ClaimService.ts`      |
| Deposit/claim submit | `packages/sdk/src/services/paylink/paylink{Deposit,Claim}Submit.ts`            |
| Noir contracts       | `packages/contracts/contracts/paylink/paylink_{direct,email}`                  |
