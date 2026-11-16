---
title: Payment Links
---

# Payment Links

A payment link (or paylink) is a shareable URL that lets a recipient discover an escrow contract on
Aztec and claim its funds if they satisfy the escrow's condition. The link carries the full
reconstruction payload inline (no backend); the funds live in a freshly-deployed per-link escrow
contract on L2.

> See: `packages/sdk/src/services/paylink/PaylinkService.ts` + `packages/sdk/src/services/paylink/*` and the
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

The contracts, the SDK and front-core support the email flavor. The web wallet turns it off by default: `emailLockedLinksEnabled` in `packages/web-wallet/src/config/features.ts` is on only when the build sets `VITE_EMAIL_LOCKED_LINKS=true`. No build configuration in this repository sets it, the e2e build included. While it is off:

- **Create:** the link options offer no "Protect payment" email lock, and `createSponsoredLink` refuses an `email` option with `EmailPaylinkUnsupportedError`. It never creates a direct link in its place.
- **Inbound links:** `decodeLink` refuses an email link with the same error. Every inbound link decodes there: `/link` (opened directly, redirected from paylink-web, pasted or scanned), Home's claim stash, and `viewLink`. `/link` shows its error card ("Email-locked payment links aren't supported in this wallet"), stashes nothing, and starts no signup, Google sign-in, zkJWT proof or transaction. The flavor comes from the decoded `paylinkType`, never from stored action names such as `Pay To Email`, `Claim With Email`, `emailPaymentAction` or `payToEmailSecret`, which direct links also use.
- **Unchanged:** direct links (create, share, claim, signup, Ethereum exits, cancel and reclaim) and payment-request links.

Email links and email-funded signups left by builds before launch are not supported. The wallet has no migration, recovery or dedicated notice for them. The email flows described elsewhere in this document, including "Web withdrawals to Ethereum" below, run in the web wallet only with the switch on; their code and unit tests stay for later use.

## 2. Lifecycle

### Web withdrawals to Ethereum

Both direct and email links support withdrawing the escrow directly to an Ethereum address. Signed-in recipients use their registered sponsorship allowance. Visitors need an available voucher on the link; new email links receive the same automatic voucher offer as direct links when the creator has sufficient allowance. Existing links are not retroactively funded. A visitor without a voucher follows the signup route and can then withdraw with registered sponsorship.

Email withdrawal supports Google on web. Enter and screen the Ethereum address and pick the output asset on the form (the fee and net amount update live), review the claim, choose **Verify email with Google**, then **Confirm and claim**. The zkJWT caller field commits to the burn's executor and payload, and through them to the destination, so an account-bound proof or a proof for another destination cannot authorize it. On a swap route that destination is oxide's swap escrow, so the web wallet plans the swap leg before the Google popup and binds the proof to the escrow it derived; the burn then pays the relayer tip that plan was quoted on. The review's Speed row can add a prover tip for a faster withdrawal (see [Faster withdrawals](../bridge/withdrawals.md#faster-withdrawals)); the fee and net amount include it, and on a swap route the plan fixes it too. Editing the address, changing the output asset, or switching between a tipped and an untipped swap requires fresh verification. Closing during sign-in or email proving invalidates the attempt; a confirmed transaction remains tracked through L2 mining and Ethereum finalization.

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

**Sender tag.** The creation flow's "Show my @tag" switch, on by default for a wallet with a tag,
puts the creator's tag in the funding transfer's sender-tag lane. The tag rides the transfer's
encrypted metadata, so nothing new is public on chain, but anyone holding the link (a bearer secret)
can decrypt that metadata and learns the creator's tag. The creator turns it off per link. The tag
is the creator's own claim, so the wallet shows "@tag sent you" only once the name registry resolves
the tag to the transfer's `from`; an invalid or unverified tag, or a failed check, reads "Someone
sent you".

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
  (`deriveDeterministicPaylinkKeys`). The secret comes from the slot's short link: an Ed25519 key
  derived from the slot (`"PLSK"`), whose public key's SHA-256 gives the 16-byte seed, then the link
  locator's `linkSecret`. Links made before short links took it straight
  from the slot (`"PLNK"`, `deriveLegacyPaylinkKeys`), and recovery tries both for every slot. The
  fallback secret is the same under either. `n` is the first free slot that day for this flavor, probed
  via the candidate addresses' initialization nullifiers and the local PXE under every class the
  flavor has had: the keys ignore the class, so an escrow of another class in the same slot would
  share the secret. Two devices racing the same slot revert on the duplicate init nullifier and the
  retry lands on `n + 1`. Flavor is mixed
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
  base64url-encoded (`packages/sdk/src/services/paylink/link/paylinkInlineCodec.ts`), about 190 bytes. The link is a
  bearer secret, so an encryption layer added no protection.
  - `secret` yields every escrow master key but one (`derivePaylinkKeys`): nullifier, viewing,
    tagging and message-signing keys all follow from it.
  - `fallbackKeyHash` (`fbpkMHash`) is the one slot the secret does not yield. Its secret is the
    creator's migration factor (the escape-door refund signs with it), derived from the master
    secret beside the escrow secret and stored on the creator's row, never in the link. A claimer
    gets the hash, which is all the escrow address needs: `PublicKeys` stores the fallback key as
    its hash, and nothing on the claim side ever needs the point.
  - `classId` names the paylink contract class the escrow was derived against. The wallet derives
    the escrow under that class, from the bundled artifact or the reviewed one in the profile
    version's artifact manifest, so a link stays claimable and refundable after the class rolls. A
    class the manifest never held is refused (`linkEscrow`).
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
  email, its memo and sender-tag lanes the creator's memo and tag. The link's own figures are never
  shown because it carries none.
- **Fragment-only** — the payload sits in the URL **fragment** (`#…`), which is never sent to a
  host, keeping it out of request logs and `Referer` headers.
- **Fail-closed decode** — a hard ≤256-byte cap is enforced before CBOR decode; malformed,
  oversized, or out-of-range input throws a single opaque error.

```
https://paylink.zk.money/claim#<base64url-cbor>
                               └ decode → derive keys → read escrow ┘
```

`parsePaylinkUrl` reads the fragment and calls `decodePaylinkInline` — no network, no decryption.

### Short links

A shared link carries only a kind byte and the 16-byte seed: `<wallet>/link#<23 chars>`, or
`zk.money/p#<23 chars>` once the apex routes it (`VITE_ZK_MONEY_LINK_HOST`). The full fragment
above, with the seed as an extra key, stays the wallet's internal form and the creator's row.

- **Locator log** — the sponsored create batch also calls `LinkLocator.announce(tag, payload)`
  (`packages/contracts/contracts/link_locator`). The payload is the fragment's CBOR map without
  the secret, signed by the link's key and encrypted under its seed; the tag is a hash of the
  secret. The locator is never deployed: its address is a function of its
  class, so every client derives it. Its class is a per-instance `linkLocator` row in the profile,
  like the escrows': new links announce under the served class, and resolving looks under every
  class `getKnownClassIds` lists. A profile version without the row hands out full links.
- **Self-paid create** — `createPaylinkContract` (the CLI's path) puts the same announce in its
  deposit's account batch, so its links are short too.
- **Envelope** — `nonce ‖ AES-256-CTR(length ‖ public key ‖ signature ‖ data ‖ padding)` across
  the log's 15 fields of 31 bytes, so every log is the same length and holds at most 355 bytes of
  data. The cipher key comes from the seed through HKDF-SHA256, with the version and kind in
  `info`, and each seal draws a fresh 12-byte nonce. The Ed25519 signature covers a domain, the
  version, the kind and the data.
- **Only the link's key opens it** — the seed is the first 16 bytes of the public key's SHA-256. A
  reader drops a payload whose public key does not hash to the seed, or whose signature fails,
  before it decodes anything. Anyone holding a link can announce under its tag, and `announce`
  reserves nothing, so a viewer can neither redirect a link nor block it; the reader takes the
  oldest signed payload. A request's key is random and stays with its request; a paylink's derives
  from the master secret, so a link holder never has it.
- **Terms** — a paylink's payload, and its full link, carry `terms`: `paylink_terms`, one Poseidon2
  hash over the deposited note's fields. Every note read refuses another note ("This link doesn't
  match its escrow"), and the claim entrypoints of a class that takes `terms` assert it against
  the note they spend. So an escrow someone else initialized at the link's address, with a copy of
  its signed payload, is neither shown nor claimed through the link. A link without terms, made
  before them or rebuilt by a resync from the creator's own funding transfer, claims against the
  note it reads.
- **Resolve** — `/link#<seed>` runs `resolveShortPaylink`: seed → secret → tag, one
  `getPrivateLogsByTags` query on the locator's siloed tags, open and check the signature, then
  accept the payload only if its escrow's initialization nullifier is among the announcing tx's
  nullifiers. The screen then
  replaces the fragment with the full one, so every later step is unchanged. Until the create tx
  lands the link shows the boot splash and retries.
- **Requests** use the same locator with their own kind byte. The first Share or Copy of a Receive
  code publishes the code's own fragment under a fresh key, in a sponsored tx with no passkey;
  the pay page resolves `/request#<seed>` (`zk.money/r#<seed>` on the apex) back to that
  fragment. The short link names no payee: a path reaches the host and link-preview bots, and the
  payload carries the tag. The publish runs as a `request-link` operation, so the bell shows it
  publishing, ready or not published. The Receive QR keeps the compact code, which scans with no
  transaction, until the publish lands, then encodes the short link; while it publishes, the QR's
  logo spot spins.
- **Gas** — `announce` is a fixed private shape (one full log), priced
  exactly by `linkAnnounceEffects` (`claimFpcGasModel.ts`) and pinned to the measured
  `sponsor[link_locator.announce]` row. Every sponsored create shape in the ClaimFPC gas table
  carries it.
- **Security** — the seed is the only secret, and tags are public, so guessing runs offline:
  2^128 work per link. The fallback secret never derives from the seed, so refunds stay with the
  creator.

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
holds the link holds the escrow's keys, so `exitPaylinkWithVoucher` (sdk `services/paylink/claim/paylinkVoucher.ts`)
builds a `sponsor` batch with the escrow as the FPC's `user`, carrying `claim_to_l1`, the broadcast
of the burn's finalization request and the token's `publish_da`: no account call, no passkey, no registration. `paylinkVoucherUses` reports whether a link
still carries one. Email exits use the same sponsorship with a destination-bound zkJWT proof.

The same voucher pays an L2 claim. `claimSponsoredPaylink` with `voucher` set rides the voucher rail with the escrow as the FPC's `user`; the recipient account authorizes the claim intent through `authorize_intents`. Its signing key is bound into the account address, so a fresh account needs no initialization call. A recipient signing up from the link needs no allowance of their own. The web wallet takes the voucher first whenever the escrow still holds a use and falls back to the claimer's registered rail otherwise (`claimRail`). Only a read that succeeded can call the voucher spent: a read that failed leaves a claimer with a rail of their own on that rail, and stops one without on a retryable `VoucherReadError` rather than a refusal.

In the web wallet direct and email links are vouchered when the creator's allowance covers the gift
(`voucherAvailable`, checked on the review sheet), and the link page offers a visitor with no
account "Claim to an external wallet" beside signup whenever the escrow still holds a use
(`useLinkVoucher`), held until the page's own status read is over: both reads register the escrow in the PXE, and two registrations of one contract at once corrupt the store. The cash-out takes the same output asset choice as an account holder's withdrawal: a non-DAI output burns to oxide's swap escrow, and the voucher batch broadcasts the escrow's swap operation (`teeUnsignedInteractions`) beside the burn's finalization request. The burn is recorded in the same withdrawal store as the wallet's own, with
source `paylink` and the opaque link identity, so the tracker walks it to `done` and
reopening the link in the same browser shows the withdrawal's progress instead of "already claimed".

A claim to Ethereum spends the whole escrow, so both L1 routes count the escrow amount against the per-withdrawal limit of USD 5,000, fees included: the account holder's `claimLinkToL1` and the visitor's `cashOutLink`. A link above the limit cannot be claimed to Ethereum, because the amount is fixed and the wallet does not split it. `ClaimToL1Modal` shows the reason and keeps Claim, email verification and Confirm disabled. Both gateways refuse the link again before they record or burn anything. Claiming the link into a zk.money account has no such limit, and creating a link has none either.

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

### How the creator learns of a claim

The creator's wallet learns of a claim by looking up the paylink note's nullifier on the node, which takes under a second. That lookup runs inside the session's paylink sweep (`web-wallet/src/features/paylink/paylinkTasks.ts`), every 60 seconds (`SWEEP_MS`). After a login, the first pass waits for the boot milestones `firstBalance`, `depositsReplayed` and `movesReplayed`, each up to its bound in `front-core/src/engine/milestones.ts`. Each pass first rebuilds the sent links from the account's private transfer events, which waits behind the PXE boot sync, and only then does `sweepLinks` check each open link's nullifier. That check is the only step that sees a claim made by another account, so a link claimed while the creator was away can show as unclaimed for several minutes after the creator logs in.

Opening a sent link's detail asks the sweep for an immediate pass (`recheck`), and the link's recovery waits for its answer; the pass still cannot start before the boot milestones. The activity row does not wait: it offers Cancel from the stored status. A cancel that comes after a claim spends the same nullifier, so it fails with "This paylink has already been claimed or refunded." No funds are at risk.

## 7. Known gaps & caveats

- Email/JWT commitments use the packed-hash migration described in
  [`zkjwt-proof-caching.md`](zkjwt-proof-caching.md), so old email links and cached proofs are not
  compatible.
- **A creator can recover from the master secret alone.** `PaylinkService.recoverPaylinks` scans the
  `(day, n, flavor)` grid under every known class, probes each candidate address's private
  initialization nullifier (public tree data), reads the deposit `txHash` from the hit block's tx effects, and returns everything
  `refundPaylink` needs — no link, no local state. Paylinks created before the nonce derivation
  landed have random secrets and are refundable only from the local paylink row or link.
- **A refund orphans the voucher.** The gift costs the creator one use whether or not the link is
  ever claimed; a refunded link leaves its voucher unspent. An unvouchered link still needs a
  claimer with a registered allowance.

## 8. Key files

| Area                  | Path                                                                            |
| --------------------- | ------------------------------------------------------------------------------- |
| Service               | `packages/sdk/src/services/paylink/PaylinkService.ts`                           |
| Processor factory     | `packages/sdk/src/services/paylink/create/PaylinkProcessorFactory.ts`           |
| Processors            | `packages/sdk/src/services/paylink/create/processors/*PaylinkProcessor.ts`      |
| Claim services        | `packages/sdk/src/services/paylink/claim/claimServices/Paylink*ClaimService.ts` |
| Deposit submit        | `packages/sdk/src/services/paylink/create/paylinkDepositSubmit.ts`              |
| Claim submit          | `packages/sdk/src/services/paylink/claim/paylinkClaimSubmit.ts`                 |
| Noir contracts        | `packages/contracts/contracts/paylink/paylink_{direct,email}`                   |
| Voucher + bearer exit | `packages/sdk/src/services/paylink/claim/paylinkVoucher.ts`                     |
| Web cash-out          | `packages/web-wallet/src/features/paylink/paylinkExit.ts`                       |

## Withdrawal source

A link withdrawal reads its token from the escrow note. That token selects the source deployment for the TEE signer, ClaimFPC rail, per-transaction cap, swap factory and withdrawal record. A token that is absent from the current and historical manifests blocks the withdrawal. A saved swap plan must name the same source portal and token. Quotes discard the previous source's fee and tip when the link source changes.

The voucher exit also checks that its supplied token equals the escrow note token before it constructs the burn. Existing funded links keep their source identity when a new staging generation becomes active.
