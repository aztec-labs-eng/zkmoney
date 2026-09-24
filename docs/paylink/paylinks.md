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

> The email flavour relies on a zkJWT proof that can be [cached and reused](zkjwt-proof-caching.md),
> reducing repeat-verification cost.

### Web wallet availability

The email flavor is fully supported by the contracts, the SDK and front-core, but the web wallet ships its product UI off. `packages/web-wallet/src/config/features.ts` holds the switch as a checked-in `false` (not a `VITE_` input, so no build environment re-enables it), and `packages/web-wallet/src/features/paylink/paylinkUiPolicy.ts` applies it. While it is off:

- **Unavailable:** creating an email-locked link (the "Protect payment" controls), copying or sharing an email link from history, claiming an email link into the wallet (Home's prompt, including a cached zkJWT proof), claiming or cashing an email link out to Ethereum (registered and voucher rails, swap routes included), and starting an email-funded signup or redeeming its golden ticket. Every web entry point (`createSponsoredLink` with an email, `claimSponsoredLink`, `claimLinkToL1`, `cashOutLink`, both `obtainEmail*Proof` functions, `redeemGoldenTicketForLink`) refuses before any OAuth popup, proof-cache read, ticket redemption, account creation or transaction. An email link opened on `/link`, pasted, scanned, or resumed from a stash, an activation prompt or a pending registration shows an unavailable notice instead of a claim.
- **Kept:** history rows and their status, recipient email, expiry and refund transaction; the stored link and fallback secret; claim reconciliation and rescan; submitted claims, burns and ticket registrations, which still reconcile and finalize with their progress visible; the sender's Cancel inside the refund window and Reclaim after the claim window (`creatorLinkActions.ts`), and migration recovery. A pending registration an email link was meant to fund keeps its reservation, terms and account binding; only the claim is withheld, and its terms record the funding link's flavor (stamped at signup, or the first time the link is reopened for terms written before the record existed) so a tab that does not hold the link still says so instead of asking for a deposit.
- **Unchanged:** direct links (create, share, claim, signup, voucher and registered Ethereum exits, cancel and reclaim) and payment-request links. A direct link shared through an email app is still a direct link. Stored action names (`Pay To Email`, `Claim With Email`, `emailPaymentAction`, `payToEmailSecret`) are shared by both flavors and are not what the policy reads: it reads the decoded `paylinkType` or the normalized row `flavor`.

Disabling recipient claims does not move the refund windows: between the refund window closing and the claim window expiring an unclaimed email escrow waits for expiry, then the sender reclaims it. Retained email behavior is exercised by unit tests that mock the switch; the shared E2E build takes no email opt-in. The browser payments suite (`packages/web-wallet/e2e/payments/paylink.spec.ts`) seeds a legacy email escrow through the SDK as the creator wallet's own account (`packages/sdk/test/sandbox/legacyEmailEscrow.ts` rebuilds it from the wallet's cached master key and the virtual authenticator's passkey) and checks the unavailable link page for a signed-in browser and a visitor, the stored row without Copy / Share, and the creator's own Reclaim from the history sheet past the claim window, recorded on the row with its refund hash; the SDK sandbox suite (`test/paylink/email/failures.sandbox.test.ts`) covers the email escrow's post-expiry refund at the SDK layer.

## 2. Lifecycle

### Web withdrawals to Ethereum

Both direct and email links support withdrawing the escrow directly to an Ethereum address. Signed-in recipients use their registered sponsorship allowance. Visitors need an available voucher on the link; new email links receive the same automatic voucher offer as direct links when the creator has sufficient allowance. Existing links are not retroactively funded. A visitor without a voucher follows the signup route and can then withdraw with registered sponsorship.

Email withdrawal supports Google on web. Enter and screen the Ethereum address and pick the output asset on the form (the fee and net amount update live), review the claim, choose **Verify email with Google**, then **Confirm and claim**. The zkJWT caller field commits to the burn's executor and payload, and through them to the destination, so an account-bound proof or a proof for another destination cannot authorize it. On a swap route that destination is oxide's swap escrow, so the web wallet plans the swap leg before the Google popup and binds the proof to the escrow it derived; the burn then pays the relayer tip that plan was quoted on. Editing the address or changing the output asset requires fresh verification. Closing during sign-in or email proving invalidates the attempt; a confirmed transaction remains tracked through L2 mining and Ethereum finalization.

The withdrawal record carries an opaque hash of the paylink reconstruction inputs so reopening the link in the same browser shows its withdrawal status without persisting the bearer secret. Legacy records with a nonzero initialization hash remain discoverable; zero initialization hashes alone cannot distinguish initializerless links. A known broadcast hash survives receipt timeouts and the tracker recovers from the indexed burn. The escrow's claim window, registry checks and single-spend protection still apply. Apple web verification is outside this flow.

1. **Create** — the sender commits to the recipient identity, deploys the escrow, and funds it in a
   single tx. The deposit uses constrained on-chain delivery and sets the delivery sender to the
   escrow contract.
2. **Share** — the reconstruction payload is encoded inline into the link fragment (plaintext CBOR,
   no backend; see §5).
3. **Claim** — the recipient decodes the link, recreates the contract address, and submits the
   flavour-specific proof. The contract checks the proof against the committed identity and
   transfers the funds.
4. **Refund** — the original sender can reclaim the funds while the refund window is open
   (`now ≤ refundable_until`; the window opens at creation and may overlap the claim window) or
   after the claim window closes (`now > until_claimable`). Inside the overlap the first of
   claim/refund to land wins; the other fails on the shared nullifier.

## 3. Escrow note

Each escrow stores a single `SinglePrivateImmutable` note:

```noir
struct PaylinkNote {
    hash: Field,                       // recipient commitment; 0 for direct
    sender_hash: Field,                // Poseidon2::hash([sender], 1) — refund binding
    data: Field,                       // packed amount and claim-window timestamps
    refundable_until: Field,           // end of the creator refund window (opens at creation)
    oidc_key_registry: AztecAddress,   // email registry binding; zero for direct
    vkey_hash: Field,                  // email zkJWT vkey binding; zero for direct
    token_address: AztecAddress,       // token selected for this link
}
```

The creator's optional memo (≤ `PAYLINK_MEMO_MAX_BYTES` UTF-8, truncated client-side) and tag ride
the funding transfer's `Transfer.meta`, not the note. The claimer decrypts the escrow's funding
`Transfer` event with the link's keys (`readDepositMeta`), shows the memo on the claim screen, and
forwards the meta into `claim`, so their own receive event carries it and a rebuilt wallet recovers
it from chain events. The refund forwards the creator's memo the same way. Nothing is in the link,
so the accountless landing page cannot show it. See
[Paylink Contracts §2](paylink-contracts.md#2-the-escrow-note).

## 4. Creation

`PaylinkService.createPaylinkContract(args, flavor)` computes the identity commitment, instantiates
the escrow, authorizes the funding transfer, and submits the deposit.

- Both contracts are initializerless: their registered instance has `initHash = 0`, so the escrow
  address is a pure function of the key material. Deposit params are ordinary private calldata to
  `deposit(...)`; after constructing every deposit effect, that function manually emits the one-time
  private initialization nullifier. Claim, refund and note-sync entrypoints explicitly assert
  initialization. `amount`/`token`/funder are transitively bound by the funding pull's authwit; the
  claim window only shapes the creator's own note.
- The escrow's `secret` and `taggingSecret` are derived from the creator's master secret and a
  `(day, n, flavor)` nonce, under separate frozen domain separators
  (`deriveDeterministicPaylinkKeys`). `n` is the first free slot that day for this flavor, probed
  via the candidate address's initialization nullifier and the local PXE; two devices racing the
  same slot revert on the duplicate init nullifier and the retry lands on `n + 1`. Flavor is mixed
  into the hash so a direct and an email paylink made on the same day never share a secret. Creation
  requires a master secret (or bring-your-own `paylinkKeys`).
- An **auth witness** built for the selected token authorizes the funding transfer
  (`sender → escrow`). `deposit` performs the private-to-private transfer internally
  (`OxideToken::at(token_address).transfer(sender, paylink, amount, meta, 0)`), and nullifies the
  sender's notes as part of the deposit.
- The funding transfer's `meta` carries the paylink-created lane: flavor, the nonce `day`, the
  escrow's `secret`, the fallback key's hash (`fbpkMHash`) and the lock email. The token delivers
  the transfer to both parties and a link holder can decrypt the escrow's copy, so the lane carries
  only what the link gives them anyway; the `fallbackSecret` never leaves the creator. The creator's
  own copy is the resync record: `rebuildPaylinks` (front-core) reads those copies on the
  creator-side upkeep mounts from a persisted block cursor (a reorg margin behind, never past a
  deferred link or PXE's synced block, like the transfer scanner) and, with the cached master secret,
  `PaylinkService.recoverPaylinkFromTransfer` checks that the lane's secret and key derive the
  escrow the transfer funded, then finds the slot `n` on the lane's `day` whose derivation matches,
  which yields the creator-only fallback secret. A lane from anyone else's master secret, or from
  bring-your-own keys, yields nothing. The creator tags the funding transaction, so the link carries
  `escrowTagSecret` for the claimer, on both the direct and the sponsored path.
- Both deposit entrypoints take the funding `sender` explicitly, so the same call works when the
  account submits it directly or a ClaimFPC sponsors it. They also take `token_address` as a
  per-link argument and persist it in the note; there is no compile-time paylink token constant.
- Both contracts deliver the note with
  `MessageDelivery::onchain_constrained().with_sender(self.address)`. Setting the sender to the
  escrow lets a holder discover the note without first registering the depositor as a PXE sender.

## 5. Link & encoding

The URL fragment names the escrow; everything else is read from chain. There is no backend.

- **Plaintext CBOR, no encryption** — the fragment is an integer-keyed CBOR map of
  `{secret, paylinkType, classId, chainId, rollupVersion, fallbackKeyHash, escrowTagSecret?}`,
  base64url-encoded (`packages/sdk/src/services/paylink/paylinkInlineCodec.ts`), about 190 bytes. The link is a
  bearer secret, so an encryption layer added no protection.
  - `secret` yields every escrow master key but one (`derivePaylinkKeys`): nullifier, viewing,
    tagging and message-signing keys all follow from it.
  - `fallbackKeyHash` (`fbpkMHash`) is the one slot the secret does not yield. Its secret is the
    creator's migration factor (the escape-door refund signs with it), derived from the master
    secret beside the escrow secret and stored on the creator's row, never in the link. A claimer
    gets the hash, which is all the escrow address needs: `PublicKeys` stores the fallback key as
    its hash, and nothing on the claim side ever needs the point.
  - `classId` pins the paylink contract class the escrow was derived against. A build carrying
    another class would derive another address, so it refuses the link instead (`assertLinkClass`).
  - `chainId` is the L1 chain id of the rollup the escrow was funded on: a testnet link opened on
    mainnet is refused (`assertLinkChain`) rather than resolving to an escrow that exists nowhere.
  - `rollupVersion` is that rollup's version. Two deployments on one L1 chain (a generation roll, a
    testnet reset) share a chain id and, with unchanged contracts, a class id too, so without it a
    link could resolve to the same escrow address on a rollup that never held the note.
  - `escrowTagSecret` is the ECDH point behind the `(creator -> escrow)` tag on the escrow's token
    note. The pinned oxide token tags the creator's own Transfer copy with the tx's tag sender, so
    the creator must tag the funding tx and a claimer needs this point to find the note. Once the
    token pins the sender's copy to `from`, the escrow can tag its own note again and the key
    drops out with no format change.
- **Read from chain** (`PaylinkService.resolveLink`) — the funding tx is located from the escrow's
  initialization nullifier (`findEscrowDepositTx`); the escrow note gives the amount, the claim
  window and, for an email link, the commitment; the funding transfer's created lane gives the lock
  email, its memo lane the creator's memo. The link's own figures are never shown because it
  carries none.
- **Fragment-only** — the payload sits in the URL **fragment** (`#…`), which is never sent to a
  host, keeping it out of request logs and `Referer` headers.
- **Fail-closed decode** — a hard ≤256-byte cap is enforced before CBOR decode; malformed,
  oversized, or out-of-range input throws a single opaque error.

```
https://paylink.zk.money/claim#<base64url-cbor>
                               └ decode → derive keys → read escrow ┘
```

`parsePaylinkUrl` reads the fragment and calls `decodePaylinkInline` — no network, no decryption.

## 6. Claiming

The recipient app decodes the plaintext fragment, generates the appropriate proof, and passes it
into the contract:

- **`paylinkDirect`** — no proof; bearer claim.
- **`paylinkEmail`** — zkJWT derived from a Google/Apple sign-in; verified against the committed
  packed email hash and issuer-scoped `OidcKeyRegistry`. Its
  `assert_valid(h_iss, aud_hash, jwk_id, iat)` call also rejects the proof after the verified JWT
  `iat` plus 14 days.

Both contracts expose `claim(recipient, authwit_nonce)` (with the zkJWT fields prepended for the
email flavour) under `#[authorize_once("recipient", "authwit_nonce")]`. A self-claim passes nonce
`0`; a ClaimFPC-sponsored claim uses a fresh nonce and consumes the recipient's authwit, so the FPC
can pay the fee without becoming the payout target.

A recipient with no account can still cash a direct link out to Ethereum. The creator hands the link
a **voucher** at creation: one use of their own ClaimFPC allowance, minted by `gift_voucher` as a
single-use note the escrow owns on the FPC's `voucher` rail
([Fee sponsorship §1.10](../fees/fpc.md#110-vouchers-a-subscription-minted-by-a-gift)). Whoever
holds the link holds the escrow's keys, so `exitPaylinkWithVoucher` (`paylink/paylinkVoucher.ts`)
builds a `sponsor` batch with the escrow as the FPC's `user`, carrying `claim_to_l1`, the broadcast
that releases the burn and the token's `publish_da`: no account call, no passkey, no registration. `paylinkVoucherUses` reports whether a link
still carries one. Email exits use the same sponsorship with a destination-bound zkJWT proof.

The same voucher pays an L2 claim. `claimSponsoredPaylink` with `voucher` set rides the voucher rail with the escrow as the FPC's `user`; the recipient account authorizes the claim intent through `authorize_intents`. Its signing key is bound into the account address, so a fresh account needs no initialization call. A recipient signing up from the link needs no allowance of their own. The web wallet takes the voucher first whenever the escrow still holds a use and falls back to the claimer's registered rail otherwise (`claimRail`). Only a read that succeeded can call the voucher spent: a read that failed leaves a claimer with a rail of their own on that rail, and stops one without on a retryable `VoucherReadError` rather than a refusal.

In the web wallet direct and email links are vouchered when the creator's allowance covers the gift
(`voucherAvailable`, checked on the review sheet), and the link page offers a visitor with no
account "Claim to an external wallet" beside signup whenever the escrow still holds a use
(`useLinkVoucher`), held until the page's own status read is over: both reads register the escrow in the PXE, and two registrations of one contract at once corrupt the store. The cash-out takes the same output asset choice as an account holder's withdrawal: a non-DAI output burns to oxide's swap escrow, and the voucher batch broadcasts the release paired with the escrow's swap operation (`teeUnsignedInteractions`). The burn is recorded in the same withdrawal store as the wallet's own, with
source `paylink` and the opaque link identity, so the tracker walks it to `done` and
reopening the link in the same browser shows the withdrawal's progress instead of "already claimed".

Email refunds similarly take `(sender, authwit_nonce)` under
`#[authorize_once("sender", "authwit_nonce")]`, allowing ClaimFPC sponsorship without changing the
refund recipient. Direct refunds take the same `(sender, authwit_nonce)` pair under the same guard,
so both flavors ride the registered rail.

Claim status is derived from the paylink note's nullifier: read the deposit tx's first note hash,
derive the app nullifier, silo it, and query the nullifier tree — present ⇒ consumed by claim or
refund.

Per-flavour claim orchestration lives in
`paylink/claimServices/Paylink{Direct,Email}ClaimService.ts`, with shared submit helpers in
`paylinkClaimSubmit.ts` / `paylinkDepositSubmit.ts`.

## 7. Known gaps & caveats

- Email/JWT commitments use the packed-hash migration described in
  [`zkjwt-proof-caching.md`](zkjwt-proof-caching.md), so old email links and cached proofs are not
  compatible.
- **A creator can recover from the master secret alone.** `PaylinkService.recoverPaylinks` scans the
  `(day, n, flavor)` grid, probes each candidate address's private initialization nullifier (public
  tree data), reads the deposit `txHash` from the hit block's tx effects, and returns everything
  `refundPaylink` needs — no link, no local state. Paylinks created before the nonce derivation
  landed have random secrets and are refundable only from the local paylink row or link.
- **A refund orphans the voucher.** The gift costs the creator one use whether or not the link is
  ever claimed; a refunded link leaves its voucher unspent. An unvouchered link still needs a
  claimer with a registered allowance.

## 8. Key files

| Area                  | Path                                                                      |
| --------------------- | ------------------------------------------------------------------------- |
| Service               | `packages/sdk/src/services/PaylinkService.ts`                             |
| Processor factory     | `packages/sdk/src/services/paylink/PaylinkProcessorFactory.ts`            |
| Processors            | `packages/sdk/src/services/paylink/processors/*PaylinkProcessor.ts`       |
| Claim services        | `packages/sdk/src/services/paylink/claimServices/Paylink*ClaimService.ts` |
| Deposit/claim submit  | `packages/sdk/src/services/paylink/paylink{Deposit,Claim}Submit.ts`       |
| Noir contracts        | `packages/contracts/contracts/paylink/paylink_{direct,email}`             |
| Voucher + bearer exit | `packages/sdk/src/services/paylink/paylinkVoucher.ts`                     |
| Web cash-out          | `packages/web-wallet/src/features/paylink/paylinkExit.ts`                 |

## Withdrawal source

A link withdrawal reads its token from the escrow note. That token selects the source deployment for the TEE signer, ClaimFPC rail, portal fee, swap factory and withdrawal record. A token that is absent from the current and historical manifests blocks the withdrawal. A saved swap plan must name the same source portal and token. Quotes discard the previous source's fee and tip when the link source changes.

The voucher exit also checks that its supplied token equals the escrow note token before it constructs the burn. Existing funded links keep their source identity when a new staging generation becomes active.
