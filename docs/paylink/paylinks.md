---
title: Payment Links
---
# Payment Links

A payment link (or paylink) is a shareable URL that lets a sender pay a recipient without knowing any of the recipient's payment details in advance — no wallet address, no account, not even whether the recipient has signed up yet. Rather than going straight to the recipient, the funds are locked in a per-link escrow contract on Aztec L2, and the paylink URL carries everything needed to claim them. The sender then shares the paylink with the recipient over any channel (e.g. iMessage, Signal, email etc). To claim, the recipient can either withdraw to an Ethereum L1 address (no Aztec account required) or claim directly on Aztec L2, keeping the payment fully private.

When a paylink is created, it can be bound to an email address or other identifiers or conditions, requiring the recipient to prove they satisfy those conditions before claiming (e.g. proving ownership of an email address). This protects the paylink so that it may only be claimed by the intended recipient.

## Paylink Formats

Paylinks come in two link formats: **inline** and **hosted**. These formats differ only in whether the claim payload is carried inside the link itself or stored as an encrypted blob the link points to. In both, the funds sit in a freshly-deployed per-link escrow contract on Aztec L2, and any sensitive information lives in the URL fragment (after the `#`), which the browser never sends to a server, so the paylink's contents never leave the client on navigation.

- **Inline** — the entire claim payload is encoded directly in the URL fragment, in the clear. **No encryption needed**: since the fragment is never sent to a server, there's no backend in a position to read it. Fully self-contained, no backend dependency. Trade-off: longer URLs.
- **Hosted** — the encrypted payload is uploaded to a storage backend and the URL references it by hash, with the decryption key in the fragment (`paylink.zk.money/{hash}#{key}`), working like an encrypted URL shortener. The backend only ever sees opaque ciphertext and its hash, never the key or the contents. Trade-off: short, shareable URLs, but claiming depends on the paylink storage service being reachable.

Either way the link is bearer-by-possession (subject to the paylink's claim condition).

**Rule of thumb:** **hosted** is the default for everyday sharing (clean, short links); **inline** is the resilient/trustless option — no backend to depend on — making it the natural fit for recovery and self-sovereign exit flows.


> See: `packages/sdk/src/services/PaylinkService.ts` + `packages/sdk/src/services/paylink/*`
> and the Noir contracts under `packages/contracts/contracts/paylink/*`.
>
> **Deep dives:** [`paylink-contracts.md`](paylink-contracts.md) — on-chain
> escrow, claim, and refund mechanics; [`zkjwt-proof-caching.md`](zkjwt-proof-caching.md)
> — how the email zkJWT proof is cached and reuse-validated on-device (its
> standalone circuit lives under `packages/contracts/circuits/zkJWT`); and
> [`paylink-storage.md`](paylink-storage.md) — the trustless backend that stores
> and returns the encrypted link payload, acting as sort of encrypted URL shortening service

## Paylink Flavours

There are **four**. All share the same shape and lifecycle; they differ only in
how the recipient proves they are allowed to claim.

| Flavour          | Contract        | Identity bound      | Claim proof                        | Registry                         |
| ---------------- | --------------- | ------------------- | ---------------------------------- | -------------------------------- |
| `paylinkDirect`  | `PaylinkDirect` | none (bearer)       | none — anyone with the link claims | no                               |
| `paylinkEmail`   | `PaylinkEmail`  | email address       | zkJWT (Google / Apple sign-in)     | yes — `EmailRegistry`            |
| `paylinkZKPName` | `PaylinkZKPName`| legal name          | zkPassport proof bundle            | yes — `ZKPassportRegistry` (TBD) |
| `paylinkTwitter` | `PaylinkTwitter`| X / Twitter handle  | zkTLS attestation                  | no                               |

Flavours are keyed by `ContractName` (`DEFAULT_CONTRACTS.paylink{Direct,Email,ZKPName,Twitter}`).
`PaylinkProcessorFactory` maps each to its processor
(`DirectPaylinkProcessor`, `EmailPaylinkProcessor`, `NamePaylinkProcessor`,
`TwitterPaylinkProcessor`).

> **Currently in the app:** only the **email** and **direct** flavours are wired
> into the zkMoney app. The email flavour relies on a zkJWT proof that can be
> [cached and reused](zkjwt-proof-caching.md), reducing repeat-verification cost.

## 2. Lifecycle

1. **Create** — the sender commits to the recipient identity, deploys the escrow,
   and funds it in a single tx. The deposit emits an off-chain note.
2. **Store & share** — the link payload is AES-encrypted client-side and uploaded
   to the storage backend as an opaque blob.
3. **Claim** — the recipient fetches the blob, decrypts it, recreates the contract
   address, and submits the flavour-specific proof. The contract checks the proof
   against the committed identity and transfers the funds.
4. **Refund** — the original sender can reclaim the funds before the claim window
   opens (`refund_pre_claim`) or after it closes (`refund_post_claim`).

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

A paylink can be created either directly on Aztec L2, or on Ethereum L1 by depositing through a portal (no Aztec account needed).

`PaylinkService.createPaylinkContract(args, flavor)` computes the identity
commitment, instantiates the escrow, authorizes the funding transfer, and
submits the deposit.

- All four contracts are initialized through an `#[initializer] fn deposit(...)`
  method (**not** a constructor).
- The funding transfer (`sender → escrow`) rides on an **auth witness** built for
  the bound token; `deposit` performs the private-to-private transfer internally
  (`AssertedToken::transfer_private_to_private(sender, paylink, amount)`), and
  nullifies the sender's notes as part of the deposit.

## 5. Link & storage

The link payload is protected as follows:

- **Encrypted client-side** with a random 128-bit AES key (AES-128-CBC, random IV
  prepended).
- **Stored by hash** — the ciphertext is uploaded to the
  [storage backend](paylink-storage.md) (`PaylinkStorageClient`), keyed by
  SHA-256 of the ciphertext truncated to 14 bytes (112 bits).
- **Key never leaves the URL** — the AES key sits in the URL **fragment** (`#…`),
  which browsers never send to the server. The backend only ever sees opaque
  ciphertext and its hash.

```
https://claim.zk.money/{hash}#{aesKey}
                       └ locate ┘ └ decrypt ┘
```

`parsePaylinkUrl` splits the path hash from the fragment key, fetches the blob,
recomputes the truncated hash to detect tampering, and decrypts with the
fragment key.

## 6. Claiming

The recipient app decrypts the link, generates the appropriate proof, and passes
it into the contract:

- **`paylinkDirect`** — no proof; bearer claim.
- **`paylinkEmail`** — zkJWT derived from a Google/Apple sign-in; verified against
  the committed email hash and the `EmailRegistry`.
- **`paylinkZKPName`** — zkPassport outer-circuit proof bundle; verified against
  the committed name disclosure commitment.
- **`paylinkTwitter`** — zkTLS attestation over the handle; verified against the
  committed `SHA-256("handle")`.

Claim status is derived from the paylink note's nullifier: read the deposit tx's
first note hash, derive the app nullifier, silo it, and query the nullifier
tree — present ⇒ claimed.

Per-flavour claim orchestration lives in
`paylink/claimServices/Paylink{Direct,Email,Twitter,ZKPName}ClaimService.ts`,
with shared submit helpers in `paylinkClaimSubmit.ts` / `paylinkDepositSubmit.ts`.

## 7. Known gaps & caveats

- **`PaylinkEmail` hardcodes its verification key and registry address**, and does
  not yet enforce a freshness window on the JWT's `iat` (open product decision).

## 8. Key files

| Area                 | Path                                                               |
| -------------------- | ------------------------------------------------------------------ |
| Service              | `packages/sdk/src/services/PaylinkService.ts`                      |
| Processor factory    | `packages/sdk/src/services/paylink/PaylinkProcessorFactory.ts`     |
| Processors           | `packages/sdk/src/services/paylink/processors/*PaylinkProcessor.ts`|
| Claim services       | `packages/sdk/src/services/paylink/claimServices/Paylink*ClaimService.ts` |
| Deposit/claim submit | `packages/sdk/src/services/paylink/paylink{Deposit,Claim}Submit.ts`|
| Storage client       | `packages/sdk/src/services/paylink/PaylinkStorageClient.ts`        |
| Noir contracts       | `packages/contracts/contracts/paylink/paylink_{direct,email,zkp_name,twitter}` |


# ToDo

- Add `rollup` version (e.g. 4)
- Add `schema` version (identifies the paylink contract interface / params)
- Add `flavour` identifier (identifies the flavour of paylink e.g. email, twitter/x)