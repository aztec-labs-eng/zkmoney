---
title: Paylink golden ticket
description:
  How a paylink gets a stranger an account, their funds and a registered tag with no L1 deposit
status: current
---

# Paylink golden ticket

A paylink recipient with no zk.money account ends up with an account, the link's funds and a
registered tag without putting anything on L1. The link pays for all of it. The L2 claim rides the
escrow's voucher, and the same batch withdraws a slice of the link to the recipient's registration
SIPA on L1. Once the funds arrive the wallet requests the sweep, and a relayer sweeps the SIPA and registers the name exactly as a deposit registration's does.

What keeps the slice small is a waiver. The wallet proves to the account-service, in a small Noir circuit, that a real paylink of at least the threshold stands behind the signup and reveals nothing else. The account-service answers with a reduced schedule of the ticket's own, out of the same cap the campaign's earned tags draw on: the fee falls to the least the service signs, its sweep fee, and the minimum deposit to zero. No oxide contract change, no operator key, no relayer of ours.

Landed across #1665 (voucher-paid claim), #1692 (batch spike), #1694 (circuit), #1695
(account-service), #1696 (wallet redeem and slice), #1698 (sandbox end to end) and #1734 (browser
flow). Prerequisite reading: [`paylinks.md`](./paylinks.md) for the escrow lifecycle,
[`../bridge/withdrawals.md`](../bridge/withdrawals.md) for the L2→L1 exit and its tips.

## 1. The recipient's path

1. Open the link as a visitor with no account. The page asks the claim server whether this network issues tickets; when it does, "Receive to zk.money" waits for the note's amount and, when it is at least the advertised threshold, stashes the link with the threshold, the reduced schedule and the amount as a ticket-funded signup. A note below the threshold keeps the choice disabled and names the minimum. A link stashed any other way is an ordinary link: it is claimed on Home after a normal signup and never spends a ticket.
2. Choose a tag, in the first of three modal steps over the payment (Figma 11118:53472). The claim
   server checks the name.
3. Create a passkey, from the welcome step that explains what the passkey does and how it is backed up (11118:53767). Inside `claimTag` the wallet reads the link's note, prices the registration slice from the advertised schedule, and spends the ticket only when the note covers it; then it requests the NameClaim, which comes back on the reduced schedule with `reduced: true`. The wizard enters the wallet right after the passkey: the name is reserved, its SIPA is not published yet, and nothing waits on the chain.
4. Home claims the link by itself. It seeds the link from the visitor page's read of the note (amount, claim window, memo, funding tx), so it starts once the claim window is open rather than after reading the note again, and hands off to the bell at once; the hero reads "Claiming @tag" with "Claiming your payment and setting up your account." A claim whose voucher read timed out behind other work is tried twice more with a backoff. Only when that try ends without a claim, or cannot run (a claim window that could not be read), does the hero ask "Claim your payment", which opens the review (11118:54014): the payment, its memo, the tag price waived, the network fee (with the prover tip when the review commits one) and what opens the wallet, priced from the note the witness read. A claim that is running or went out shows as the review's status, with no Claim.
5. The claim publishes the registration SIPA and burns to it in one transaction. For a direct link whose escrow class has `claim_with_withdrawal`, the claim is one voucher batch of five calls (§4.1): the escrow claims, sending the slice to the SIPA and the rest to the account, the token sends the account its `SIPA` event, the Noticeboard takes the registration's recovery entries, the ClaimFPC requests the withdrawal's release from aztec-relay, and the token publishes the batch's DA. The batch requests no sweep, because the SIPA holds nothing yet. The account signs nothing, so there is no passkey assertion. When the batch has no room for the broadcast (an escrow class without `claim_with_withdrawal`, or a claim without a voucher) or `CLAIM_BATCHES_REGISTRATION_BROADCAST` is off, the claim takes two transactions: the SIPA's broadcast goes first, on the account's registration rail, and the claim follows. The stash is cleared once the funds land.
6. The withdrawal is proven and a relayer of aztec-relay releases it to the SIPA. The wallet's deposit scan sees the funds and owes the SIPA's broadcast again, which this time requests the sweep from aztec-relay, with a deposit receipt from the account-service. The scan runs in the wallet, so the request waits for the wallet to be open. A relayer deploys and sweeps the SIPA and `register` runs with the reduced terms. The remainder bridges back to the recipient as a small L2 deposit. Home says "Registration pending" until then: the payment is claimed, the tag is not registered yet.

Steps 1 to 3 were already true for any signup; the ticket, and the claim that publishes the SIPA and burns to it in step 5, are what this design adds. A link below the threshold or one that cannot cover the slice is refused before a passkey is created, and `claimTag` checks both again against the live `/domain/info` before the ticket is spent, where a network that stopped issuing tickets is caught too. The copy names the payment, so the recipient is never quoted a paid deposit their link cannot fund. Every other signup, paid or campaign-waived, keeps its own path: no ticket, its address published by the broadcasts task, no leftover reservation dropped.

## 2. What registration costs and what the waiver removes

`RegistrationController._checkPayment` needs the SIPA to hold `minDeposit + fee`, the signed terms' figures, and `fee >= sweepTip`, the sweep tip of the registration's row in the forwarding table (`RegistrationController__FeeBelowSweepTip`). Every row's sweep tip is zero, because a sweep is a relay that aztec-relay pays its relayer for, so the chain sets no floor on the fee. The account service sets it: it signs no fee below its sweep fee (`ACCOUNT_REGISTRATION_SWEEP_FEE`, 0.5 by default) and refuses to boot on a schedule under it, so the cheapest registration pays 0.5 token. The sweep sends the whole signed fee to the forwarding table's beneficiary, the deployment's fee jar, and nothing to the relayer. The fee jar's funds keep the ClaimFPC's fee juice and its relay balance funded (see [FPC funding](../oxide-periphery/fpc-funding.md)), and that relay balance pays the relayer that sweeps. A further strict check sits behind the sweep: the SIPA sweeps only a balance above the fee, so the portal is always deposited a positive amount. With `minDeposit = 0`, a SIPA holding exactly the fee therefore never registers.

The ticket schedule is `fee = 0.5` (the service's sweep fee) and `minDeposit = 0` (`ACCOUNT_GOLDEN_TICKET_FEE` / `ACCOUNT_GOLDEN_TICKET_MIN`, those by default). It is not the earned schedule a campaign entitlement buys (`ACCOUNT_REGISTRATION_EARNED_FEE` / `_MIN`: the sweep fee plus a positive opening balance, 0.65 in total, asked for as 1): both come out of the one `ACCOUNT_FREE_WAIVER_MAX` cap, and the standard schedule (`fee 4.25`, `min 0.15`, asked for as 5) applies after it. The signed terms carry `ticket` beside `reduced`, and the wallet stores the ticket binding (`paylinkFunded`, the secret-free `paylinkId`, `paylinkBlocked`) with the terms: a reduced flag alone is an earned tag whose deposit is asked for, never a ticket whose burn is taken from the link. A ticket waives its tag, and so does the signed waiver on a deposit a link pays: `paylinkSignupQuote` then shows the tag as free and the whole signed fee in the network fee. With no waiver the fee's part above `REGISTRATION_SWEEP_FEE` in `@obsidion/core/constants`, the 0.5 every registration pays, is shown as the tag's price.

## 3. The burn

The link's note pays for the withdrawal that funds the SIPA and for the registration; the portal takes no cut on either the withdrawal or the return deposit the sweep bridges back. `goldenTicketQuote` in `@obsidion/core/constants` prices it from the signed schedule; front-core's `goldenTicketCoverage` adds the withdrawal fee, the prover tip it is given and the note. The burn tips no relayer: the claim's batch requests its release from aztec-relay, and the link's voucher pays for the request.

```
floor      = registrationFloor({ fee, min })                       // fee + max(min, 1 wei)
sipaTarget = max(floor, fee + bridgeRemainder)
burn       = sipaTarget + withdrawalFee + proverTip                 // proverTip: 0, or the committed tip
returned   = sipaTarget - fee
immediate  = noteAmount - burn                                      // must be positive
eventual   = immediate + returned
```

| Part               | Amount                                                       | Goes to                                                        |
| ------------------ | ------------------------------------------------------------ | -------------------------------------------------------------- |
| Signed fee         | 0.5 (`ACCOUNT_GOLDEN_TICKET_FEE`)                            | The deployment's fee jar, on sweep: the forwarding table's beneficiary takes the whole fee and no relayer is tipped |
| Bridge remainder   | 0.01 (`GOLDEN_TICKET_BRIDGE_REMAINDER`), or the signed minimum when that is larger | The recipient, as the L2 deposit the sweep bridges |
| Withdrawal fee     | The token's `WITHDRAWAL_FEES`, in the burn's payload          | The deployment's fee jar, at release                           |
| Prover tip         | 0, or the tip the review committed (`proverTip` in the terms) where the voucher rail takes a latency tip | The deployment's fee jar, with the withdrawal fee; the release request then offers the checkpoint's prover a latency tip in AZTEC |

With no prover tip the burn is the SIPA target and the withdrawal fee: 0.71 at DAI's fee of 0.2. The SIPA receives 0.51, the sweep sends the 0.5 fee to the fee jar and 0.01 comes back to L2. A 3 DAI link leaves 2.29 in the wallet at once and 2.30 once the return lands; a prover tip the burn carries comes out of both. A signed minimum above the remainder moves the SIPA target to `fee + min` and is funded once, never on top of the remainder: at `min = 1` the burn is 1.70 and 1.00 returns. The wallet and the account-service's boot check both take the withdrawal fee from `WITHDRAWAL_FEES`.

The release request's cost must fit the voucher, which pays one batch of up to the voucher rail's allowance. `registrationSlice` refuses a burn whose request costs more with `sponsorship.feesTooHigh`, before the address is published or a record exists.

The prover tip buys an earlier partial-epoch proof, so the release lands sooner (see [Withdrawals](../bridge/withdrawals.md)). Registration does not need it, so every eligibility check prices the burn with none: the pre-redemption check (`linkCoversTicketBurn`) and the account-service's boot check, and gas never fails a link. The tip is paid to the fee jar inside the burn's fee cut, whether or not the proof comes early, and the release request offers the checkpoint's prover a latency tip. Each surface that shows the split also shows the Speed row the withdrawals use (`useRegistrationSpeed` over the withdraw feature's `useSpeedChoice` and `SpeedRow`). Faster is offered only where the rail that pays the burn, the link's voucher rail, takes the offer's latency tip: `fundingOffers` quotes it against that rail's `maxLatencyTip`. Where the rail takes less, the row offers no choice and shows no proving fee, and the commit is Standard with no tip. Where Faster is offered the row starts on it rather than on Standard, and commits the chosen speed with its tip: the offered tip when Faster is chosen, `fasterIsWorthIt` holds and the note still covers the burn with it; otherwise, and when the quote fails or has not answered within 15 seconds, 0. The split does not wait for the quote: until it answers the rows price Standard and the tag step's Claim is enabled, and the quote refines the rows when it lands. A passkey started before then commits Standard with no tip (`useRegistrationSpeed`'s `settle`), and the choice stays on Standard when the quote arrives. This holds only before the passkey: the pending step's Claim waits for the quote, because its claim burns the tip already committed. A tip that would not help shows Faster as chosen and closed; a note that cannot spare it falls back to Standard. Before the terms are signed the commit lives in the ticket marker; the write that creates the registration record then stores it as its terms' `proverTip` and `speed`, which renewals carry forward, and a later surface starts from that speed. The claim batch burns that value (0 when none was committed) where the voucher rail takes a latency tip (`maxLatencyTip` above zero), so there the tip on screen is the tip burned and a reload between the review and the claim does not quote again. On a rail that takes none the burn carries no tip and the withdrawal is a standard one, whatever terms an earlier review committed, and a rail whose cap is under the release's latency tip refuses the burn with `sponsorship.feesTooHigh`. Home's own claim of a direct link has no review of its own and burns what the pre-passkey split committed; the activation sheet shows the committed tip and hands off to the review, which quotes again from the committed speed. The split folds the tip into the network fee, so a zero tip adds nothing there. The claim records the burn's confirm-to-mined time (`recordBurnDuration`), so the device's landing window learns from registrations too.

The burn and the split's tag row are priced from the schedule and the wallet's constants alone, so neither waits for a read of the registration's row. A note equal to the burn is refused. The wallet prices the burn three times: from the schedule `/domain/info` advertises before the ticket is spent, with no prover tip; from the signed terms at the review, with the tip it commits; and again from the stored terms and their committed tip as the claim batch is built (`registrationSlice`), which refuses a registration no ticket bought, a blocked binding, lapsed terms, missing terms, an address another deployment's factory minted, an unknown note amount or a note that does not cover. An unpublished address is not refused: the slice names it, and the claim publishes it (§4.1).

## 4. Components

### 4.1 The claim batch

`claimSponsoredPaylink(params, sponsor, { voucher: { withdraw } })` runs `[escrow.claim_with_withdrawal, the release request, token.publish_da]` on the voucher rail with the escrow as the ClaimFPC user. The escrow burns the slice into the `MultiStepExecutor` with the SIPA as the payload's recipient and pays the rest to the account. The release request is the ClaimFPC's own relay call for the burn, `OxideWithdrawer.withdraw` with the burn's finalization data, and the voucher pays its cost (see [Withdrawals](../bridge/withdrawals.md)). The token emits the burn's recovery data itself, from the batch's capsules, so it adds no call. No call is the account's, so the claim needs no passkey assertion. The escrow's change note is spent in the same transaction and oxide's collector squashes it as transient, so the TEE attests the escrow spend, the payout and the burn. The voucher rail relays any L1 call, so only the voucher's allowance bounds the release's cost.

An unpublished SIPA is published by the claim batch itself. `registrationBroadcastCalls` builds its calls from the session's payload, or from one rebuilt and re-signed: the `SIPA` event to the account and the Noticeboard `post` of the registration's recovery entries, up to eight in one call. They are passed as `broadcasts`, which the batch carries after the claim and before the release request the TEE batch appends, and the enclave does not sign them (`teeUnsignedInteractions`): `[escrow.claim_with_withdrawal, token.notify_sipa_recipient, noticeboard.post, the release request, token.publish_da]`. The batch requests no sweep, because the SIPA holds nothing until the withdrawal is released. `CLAIM_BATCHES_REGISTRATION_BROADCAST` is the switch, and it is on. The fallback is two transactions: the same two calls on the account's registration rail, then the claim.

The SIPA's job on the ledger of deposit broadcasts follows the batch. The claim files the job as sent under the batch's hash before the node takes the batch, and holds it while this page sends, so a page that closes mid-send leaves a job the chain decides: a batch that landed lands the job, and a batch that dropped queues it, for the ledger to publish the address by itself. The job lands unfunded. Once the withdrawal funds the SIPA, the deposit scan (`publishFunded`) owes the broadcast again, and the registration's executor asks the account-service for a [deposit receipt](../../packages/backend/account-service/README.md#deposit-receipts), which opens the rail that pays for the relay request of the sweep, the registration factory's `deployAndSweep`. That broadcast skips the recovery entries the claim's batch posted. It reuses the payload the claim sent while the same page runs; after a reload the payload is rebuilt and signed again, which spends one of the claim server's attempts.

Five calls is `MAX_SPONSORED_CALLS`, so the batch has room for the event and one `post`. A claim that would need more calls, or a claim on an escrow class without `claim_with_withdrawal`, throws `ClaimBatchFullError` before anything is built, and the wallet then falls back to two transactions, the broadcast first and the claim after it.

The merged transaction carries the calls of the two separate transactions, less the second transaction's own fee payment and subscription: the claim's calls, and the `SIPA` event and recovery entries the broadcast would send alone on the account's registration rail. Neither carries the registration data, whose record names the account: the broadcast that requests the sweep publishes it later, in a transaction of its own, as the calldata of its relay request.

The claim's transaction names the registration SIPA with or without the merge: its release request carries the burn's finalization data, whose payload pays the SIPA, for relayers to read. The sweep's relay request names the SIPA too and carries the registration data, whose record holds the owner's L1 address, the name hash and the `UserRecord` (L2 address, rollup version, public key, resolver operator), because `register` needs it, and the L1 registry stores it in the open. So an observer follows the claim to that address, the address to the account's L2 address and the account to its tag, which §6 accepts ("Observer links the claim to the tag"). What stays private either way is which link paid, its payer, its amount and the payout note.

An escrow class without `claim_with_withdrawal` ([paylink-contracts.md §5c](paylink-contracts.md))
claims with `[account.authorize_intents, escrow.claim, token.withdraw, the release request, token.publish_da]`,
five calls, which is `MAX_SPONSORED_CALLS`. The account authorizes the claim and the burn under one
passkey signature; its address commits to that key, so it can sign before it is initialized and the
batch needs no setup call. `withdraw` may also ride a non-voucher claim, which takes the same
five-call shape, though a paylink signup always has a voucher because the account is fresh.

The web flow asks for the burn explicitly through
`claimSponsoredLink(..., { fundRegistration: true })`. In that mode a missing reservation, an
unquoted tag or a note that cannot cover the slice throw instead of silently crediting the whole
note. Ordinary link claims on Home pass no such option and behave as before.

### 4.2 The circuit

`packages/contracts/circuits/golden_ticket`, built and fixtured like zkJWT. Statement: a
`PaylinkNote` of at least `threshold` in `token` exists in the note hash tree under `root`, siloed
to an escrow whose class is one of the two paylink classes, and this proof was made for L1 `owner`.

Private inputs are the seven `PaylinkNote` fields, randomness, note nonce, membership witness, the
escrow's `PublicKeys` and class id. Public inputs are `root`, `threshold`, `token`, the two class
ids and `owner`; the return value is the nullifier. Constraints: recompute the escrow address from
its class and keys with zero salt, init hash and deployer; recompute the note hash, silo and unique
hash; prove membership under `root`; check token and amount; return
`poseidon2([unique], GOLDEN_TICKET)`.

The note struct comes from the contracts' `paylink_note` library, so the circuit follows the
escrow's layout by construction. `pnpm build-contracts` re-pins `GOLDEN_TICKET_VK_BASE64` from the
artifact it just compiled through `packages/sdk/scripts/generate-vk.mjs` and fails
when it cannot, so the pin follows the circuit; `node packages/sdk/scripts/generate-vk.mjs --circuit golden_ticket --check`,
run from the repository root, reports a pin that fell behind without writing. The sdk mirror in `goldenTicket.ts` packs the same seven fields. Any
change to `PaylinkNote` means a recompile, a re-pin and a regenerated account-service fixture.

The owner is a public input and nothing more. A proof verifies only against the exact public inputs
it was made with, so a proof for one bootstrap key cannot be redeemed by another. The nullifier
lives in its own domain so it never matches the note's on-chain nullifier and cannot tie the waiver
request to the claim.

### 4.3 The witness

`prepareGoldenTicketWitness` rebuilds the escrow from the link, reads the escrow's settled paylink note through `PXE.debug.getNotes`, and fetches the header and the membership witness from the node. It returns everything but the owner and the threshold: the ABI inputs without them, the root and its block, the token, the class pair (§4.4), the unique note hash, the nullifier and the note's amount. `finishGoldenTicketWitness` binds the owner and the threshold; `buildGoldenTicketWitness` runs both. Only the owner depends on the passkey (it is the bootstrap address the MSK derives), so the wallet prepares while the visitor picks a tag and finishes after the passkey, against the threshold `/domain/info` advertises then. The wallet gates on the returned amount and the slice before proving.

The tag and welcome steps of a ticket signup start everything else the claim needs and the passkey does not decide (`prewarmGoldenTicket`): the witness above; the ACVM and ABI wasm and the circuit import; bb.js's page-wide instance with its reference string (`Barretenberg.initSingleton`, the instance the PXE's ClientIVC prover takes too, so the module, the worker pool and the reference string load once and outlive the proof); and the registration env, whose resolver-operator selection the page's `oxideEnv` read reuses for five minutes. The account-service accepts a root at most `ACCOUNT_GOLDEN_TICKET_ROOT_WINDOW` blocks old (200 by default) and does not advertise the window, so the redeem reads the head beside `/domain/info` and prepares again when the prepared root is more than 100 blocks behind it (`PREPARED_ROOT_MAX_AGE_BLOCKS`) or above it after a prune or reorg. A warm-up that failed is retried there too, and a failed proof or redeem drops the prepared witness, so a retry never posts a root the service refused.

While the claim after the passkey runs, the welcome step names its stage: "Checking your payment…" until the proof, then "Proving your ticket…", "Reserving @tag…" for the NameClaim and "Setting up @tag…" while the address derives. The proof and the NameClaim are wallet stages (`SignupStage`); `onboarding_oxide_stage` reports only the registration session's own.

`PXE.debug.getNotes` is the one note-preimage read the pinned `@aztec-labs/pxe` exposes, on a public
field. Upstream marks it debug-only because a note layout is a contract's implementation detail;
here the escrow and its `PaylinkNote` are wallet-owned. The read runs inside the PXE serial job
queue with a real job id, behind the block sync and the escrow's own `sync_state`, so overlapping
wallet work serializes with it. `NotesFilter` and `NoteDao` type the call, so a rename at the next
repin fails `pnpm build`; the sandbox test pins the accessor and recomputes the unique note hash
from the ABI inputs alone. A note the PXE does not hold, a missing header, or a note without a
witness under the chosen block throws `GoldenTicketWitnessError` (`retryable`), before anything is
redeemed. The `@aztec-labs/*` repin owner keeps the read building at every bump; the escrow owner
replaces it with an escrow utility returning the note, randomness, nonce and unique hash at the next
paylink escrow redeploy, since a new utility changes the class id and therefore every escrow address
and the circuit's class-id inputs. The escrow never nullifies its note, so the PXE still lists it
after a claim or refund. The witness read, the prepared note's re-check
(`assertGoldenTicketNoteSettled`) and a last read after the proof (`assertGoldenTicketLinkUnspent`)
each look up the escrow's spend marker in the nullifier tree, and throw the `WalletError`
`registration.ticketLinkSpent` (not retryable) once it is there.

### 4.4 Account-service

The ticket is a third entitlement beside the invite and past-user ones; the terms path does the
rest.

`POST /domain/golden-ticket { keyId, proof, root, blockNumber, owner, nullifier, classIds? }`

Checks, each failing closed: the credential gate and the request ceiling (the route names no name,
so it never spends the name budget); `owner` equals the gated subject; `threshold` and `token` from
the service's own config, and the class pair under the rule below; the node's header at `blockNumber` carries `root` and
`blockNumber` is within `ACCOUNT_GOLDEN_TICKET_ROOT_WINDOW` (200 blocks by default; boot refuses
anything but a base-10 non-negative integer, since NaN would age no root out and a negative window
would refuse the tip itself); the proof
verifies against the pinned key; the nullifier is unspent. The nullifier and the `paylink`
entitlement are written in one transaction (migration 021) with an insert that yields on conflict,
so two concurrent redemptions of one ticket resolve to one winner. A repeat with the same nullifier
and subject is `repeat`; a different subject is refused with `ticket_spent`.

**Which classes a ticket accepts.** `classIds` names the pair the proof was made for, direct then email. The wallet claims direct links only, but the email slot stays in the pair, and in the circuit, while the email contracts remain on chain until a ClaimFPC roll. Each slot must hold a reviewed class of its own flavor: the version's current `paylinkDirect` or `paylinkEmail` class, or a class the version's reviewed artifact manifest (`artifactManifestSha256`) lists under `PaylinkDirect` or `PaylinkEmail`. The wallet's `paylinkClassIds` puts the link's own class in its flavor's slot and the current class in the other, so a link made before a class roll still gets its ticket and a link under the current classes sends the current pair. A request without `classIds` is checked against the current pair. The service fetches the manifest through config-client's `createArtifactCatalog` on the first ticket that names an older class and shares it; the current pair never waits on it. While the manifest is unreachable an older class is refused with `503 ticket_classes_unavailable` and the next request fetches again. A class the manifest does not list, or a class in the other flavor's slot, is `400 ticket_class_unreviewed`; a reviewed pair the proof was not made for fails verification as `ticket_invalid`. The wallet's prover throws a failed circuit assert as the circuit's own message, and the claim copy turns each assert and each of these refusals into a plain sentence.

`POST /domain/sign` then quotes the reduced schedule for that subject, and only for the subject's
own account: `userAddress` must be the OxideAccount `GET /domain/account` predicts for the gated
subject, or the sign is refused with `owner_subject_mismatch` (403) before any claim is spent. The
paid path takes any owner.

A ticket buys one signup slot. Migration 022 binds a reduced grant to the ticket that paid for it
(`terms_grants.ticket_nullifier`, one live grant per ticket) and records the deadline of the latest
NameClaim signed for the name. A re-sign of the bound name is idempotent. A ticket binding a row an
earned tag already priced re-prices it to the ticket's schedule: the fee stays as committed into
the SIPA address, the minimum drops to the ticket's total less that fee, down to zero, and never
rises again. Signing another name with
the same ticket first retires the bound grant, allowed only once that NameClaim lapsed, its terms
went unspent on chain and its holder no longer holds the reservation; otherwise the sign is refused
with `ticket_bound` (409, `boundNameHash` says where the ticket is). A name whose bound claim lapsed
unspent and whose reservation passed to someone else is re-priced for the new holder and the ticket
is free again. Retired grants stop counting against `ACCOUNT_FREE_WAIVER_MAX`; the cap is counted
under one advisory lock, so concurrent signs for distinct names cannot overshoot it. Reduced grants
the campaign granted without a ticket keep the name for good.

Whether the terms were spent is read from the RegistrationController (`usedTermsNonces`, through the
same L1 client that supplies the chain clock) at the moment a grant would be retired. A burned nonce
means the name registered: the grant is stamped `consumed_at` (on the sign's own connection, so a
burst of refusals never waits on a second one), stays live and charged for good, the ticket's move
is refused with `ticket_bound`, and a stranger signing the lapsed name is refused with
`name_registered` (409). Without an L1 client the service cannot rule a registration out, so it
never releases a lapsed reduced grant. A registration therefore always keeps its slot, whether or
not the wallet ever reports it.

The reduced fee must be above 0 and at least the registration sweep fee
(`ACCOUNT_REGISTRATION_SWEEP_FEE`, 0.5 by default): the service refuses to boot
otherwise, refuses the sign with `reduced_schedule_invalid` (503) if an older row quotes such a
schedule, and never swaps it for the paid quote. Each signed terms object carries `reduced`, so the
wallet reads which schedule it got rather than inferring it from the amounts.

`GET /domain/info` advertises `goldenTicket.threshold` and `goldenTicket.schedule` (the ticket schedule's `fee` and `minDeposit`, base units) so the wallet can size the slice before spending a ticket. Signed terms say `ticket: true` beside `reduced` when a ticket bought them. `ACCOUNT_GOLDEN_TICKET_THRESHOLD` turns tickets on; unset or blank, the route stays unmounted. Every other value the proof is checked against comes from the config profile version the service boots on (the version `CONFIG_VERSION` pins, or `current`) and from the oxide deployment that version's `oxide` pointer selects: the token is that deployment's `l2Token`, the node is the version's `nodeUrl`, the current class pair, direct then email, is the version's `paylinkDirect` and `paylinkEmail` `classId` entries, and the older classes a ticket may name come from the version's reviewed artifact manifest. No environment variable sets them. Every boot, with tickets on or off, needs a 32-byte hex `l2Token` in the selected deployment (non-zero on mainnet) and an http(s) `nodeUrl` in the version: the manifest and profile validation refuses the documents otherwise. With tickets on, including while paused, boot also refuses a zero `l2Token` on any network and fails if either class id entry is missing or is not a 32-byte hex value. With tickets off, the class id entries are not required. Boot also requires a RegistrationController, the manifest's `accountFactory` (the reduced sign predicts the holder's OxideAccount against it, so a ticket redeemed without one could never be spent), a cap above 0 and a threshold above the slice (see section 7).
The node reads use the pinned Aztec client. For a gateway that requires authentication, set `AZTEC_NODE_API_KEY` (`/obsidion/<tier>/account-service/AZTEC_NODE_API_KEY` in SSM, mirrored from `deploy/AZTEC_NODE_API_KEY`); account-service loads it at startup and sends it as a request header on both the block-number and block-data requests. The public profile never carries it, and the boot event does not log it. An open sandbox node needs no key.

`ACCOUNT_GOLDEN_TICKET_PAUSED=1` is the kill switch: the ticket config and its boot guards stay, `/domain/info`
advertises `goldenTicket: null` and the route answers `503 ticket_paused` before it reads or spends
anything, while tickets already redeemed keep pricing their claims (the ticket store is built whether
or not tickets are accepted).
The wallet's `paylinkClassIds` reads the current classes from the paylink artifacts its contract service resolves by the same profile entries, and its link's own class from the escrow `registerEscrow` resolves. Before any note or block read it refuses a link class that is neither its flavor's current class nor one `getKnownClassIds` lists for that flavor, since `registerEscrow` finds a reviewed class by id alone. The service reads the profile once, at boot, and keeps a `CONFIG_VERSION` pin across restarts; the wallet follows `current`. After a version change that moves a paylink class or the oxide deployment, move any pin to the new version and restart the service. Until then, a ticket naming a class the pinned version does not know is refused as `ticket_class_unreviewed`, and after a token move every ticket is refused as `ticket_invalid`. The `account-service.config.resolved` boot event logs the values in force: `goldenTicketToken`, `goldenTicketNode` (the node's host and a digest of its URL) and `goldenTicketClassIds`.

Policy assumptions behind the binding, recorded here because they are not approved product
decisions: a bounded discounted offer; self-funded links are permitted; the first holder of a
forwarded email link may redeem its ticket (the funds stay behind the zkJWT); one ticket, one slot.

### 4.5 Wallet

- **Intent.** Only the visitor page turns a link into a ticket-funded signup, and only when the
  claim server advertises tickets: it stashes the link with the threshold and schedule
  (`stashTicketSignup`) and hosts the wizard with `ticketSignup`, which is what lets the wizard read
  the marker and hand the ticket to `claimTag`; any other mount of the wizard, and every other
  signup, ignores a marker left in the tab. The wizard takes the paylink services the claim needs
  (the session's token and enclave co-signer) from its host, `PaylinkOnboardingScreen`: the link
  page starts both, and `/claim` starts them only to resume a registration a link funds
  (`ClaimRoute`), so ordinary onboarding keeps running without them. The "Receive to zk.money" choice waits for the offer
  read (`/domain/info`) before it can be taken, so a slow read never sends an eligible visitor down
  the paid signup. A read that failed is not a confirmed absence: the choice offers a retry
  instead, and only a confirmed `null` (none configured, or paused) starts the ordinary signup.
  Leaving the page before the tag is claimed, by Close or by navigation, drops the
  ticket intent (nothing is committed yet) and keeps the link stashed for an ordinary claim on Home.
- **Threshold before the signup.** With a ticket on offer and a voucher, "Receive to zk.money" also waits for the note's amount from the page's status read and starts the ticket signup only when the amount is at least the advertised threshold (`ticketEligibility`, in base units; equal is eligible). Below it the choice is disabled with the minimum; a status read that stopped without the amount offers a retry; a threshold that is not base units is a failed offer read. The welcome step applies the same check, beside the coverage check, before a new passkey: the CTA on either device and every action behind it, retries included, hold. A link whose ticket signup already has a saved account or a registration (`ticketSignupResumable`) skips the check, so a raised threshold never strands it. The redeem in `claimTag` still compares the witness's note with the live threshold before anything is spent.
- **Passkey selection.** A new ticket signup creates a new passkey. It does not select an account from a generic key cache or a nameless wallet identity. Before opening the authenticator, the browser saves a creation attempt against the secret-free paylink ID and RP in localStorage. Account creation saves the credential ID, L2 address and requested tag before committing the session, so failure during key collection or account persistence still leaves a recoverable binding. An interruption before that checkpoint leaves an incomplete attempt: reopening it offers an explicit “Create another passkey” action and explains that the previous passkey may remain in the password manager. It never silently creates a second passkey. No redemption runs until the account binding is durable. The binding survives closing the wizard or browser; a different link creates its own account. Campaign handoff and ordinary account recovery keep their own selection rules.
- **Ticket resumption.** The pending screen selects the registration whose terms name the opened link and whose L2 address matches its saved account binding. An unrelated newer record does not replace it. If another account is active, the visitor first recovers the bound passkey; a session switch reloads the page before reading account stores or making a claim. The pending screen's status, retry and abandonment actions select that registration explicitly. A link with an existing pending registration resumes it without requesting another NameClaim.
- **Registration preflight.** The wallet checks the requested name and the selected account's existing registered name before redeeming the ticket. A taken name, an account that already owns another name, or a failed L1 read leaves the ticket unspent. Redemption then runs immediately before the NameClaim request so the quote includes the ticket entitlement.
- **Subject.** Every account-service call the signup makes carries the bootstrap subject as `keyId`,
  including in test mode where the HTTP gate is a pass-through. The ticket's entitlement and the
  NameClaim are then keyed by the same subject.
- **Order.** Ticket before the NameClaim inside `claimTag`, because the terms decide the SIPA's fee,
  so the intent hash and therefore the SIPA address the burn must target. Before the ticket is spent
  the wallet reads the note, prices the burn (`goldenTicketCoverage` with the advertised schedule
  and no prover tip) and refuses a note that does not cover it.
- **Waived means the server said so.** `signedTermsWaiveTag` reads the signed terms' `reduced` flag;
  a server without the flag is read by its fee, which every reduced schedule sets below the tag
  price. An unpriced 0/0 quote is refused rather than treated as free. A paylink funds a
  registration only when the signed terms carry `ticket: true` (`signedTermsFundableByPaylink`; a
  server without the flag is read by a waived fee above zero, since a zero fee cannot sweep): an
  earned quote, whose minimum the link would also have to cover, is not the link's to fund.
- **Deposit rows.** A signed waiver's fee is the sweep fee, owed to the fee jar with the deposit even though
  the tag price is not: the rows fold it into network funding and the total includes it. A campaign hint
  over the chain schedule still waives the tag price alone.
- **Settlement re-checks the terms.** The claim into the SIPA runs only against terms that waive the
  tag and can sweep; a paid quote at settlement is refused with the same copy as at signup.
- **The claim publishes the address.** On the tab holding the link a ticket-funded registration is bound to, its claim publishes the address (§4.1), so no surface there owes its broadcast (`claimPublishesAddress`), and a forced tick that re-signs its claim keeps the fresh payload for that claim instead. Anywhere else nothing claims, so a surface that shows the address owes its broadcast as for any registration. The claim drops a queued broadcast for the address and waits out one already proving or sent for up to a minute, claiming without a broadcast once that lands; one still undecided refuses the claim with a timeout the automatic claim retries. A merged claim the node took whose outcome is unknown is owed under its hash, so the chain decides it and the broadcast is re-sent only if it drops. In the two-transaction fallback the broadcast the claim sends on its own is owed the same way from the send on, never sent twice, and the claim follows once it lands.
- **Review before the claim.** The third step shows the payment, the memo, the split and the opening
  balance, and its Claim runs the batch; Close enters the wallet with the payment unclaimed. Home's
  hero says "Claiming @tag" while Home claims the link or its automatic claim is still due on the
  page, "Claim your payment" once that try ended without a claim, "Registration pending" once the
  burn exists, and never asks for an L1 deposit a paylink is funding. The terms the ticket
  bought record the link as `paylinkId` (`linkIdentity`: the same secret-free hash the withdrawal
  records carry, so the bearer fragment never reaches localStorage), and the link those terms name
  continues the signup wherever it is stashed: the session marker only caches the offer for the
  review, so the link reopened on a tab that lost it (a fresh tab, a closed browser) is recognised
  from the terms and the review is rebuilt from the link's own note read (`boundTicketSignup`).
  Home's claim prompt for it is the same review (`ticketSignupContinuation`: this account's open
  registration names the stashed link), its Claim runs the same batch with the burn, and closing it
  keeps the link stashed; the pending step claims that link and no other. A stashed link no
  registration names is claimed the ordinary way, and an ordinary pending reservation is not turned
  into a paylink claim by a marker another visitor left. Both surfaces read the activation state
  (`ticketActivation`) again at the click, and the burn itself refuses lapsed terms
  (`registrationSlice`): a review whose reservation lapsed or whose burn already went out shows why
  and offers the registration page instead of a claim, since the burn is the irreversible half and a
  plain claim would leave the name unfunded. An unpublished address is no reason to wait: the claim
  publishes it.
  Renewing an expired claim from the pending step keeps the binding either way: while the re-signed
  quote can still be paid by the link the continuation goes on; a quote that cannot marks the terms
  `paylinkBlocked`, and the link stays that registration's — the pending step shows the refusal and
  offers neither the claim nor an L1 send, Home's review shows it with no Claim, and nothing treats
  the link as an ordinary claim — until a later re-sign waives the tag again or the registration is
  abandoned. The resume machine reads such a re-signed claim as ordinary and reports nothing, so the
  refusal is carried to the sheet by the tick itself. Logging out of the pending step abandons
  nothing: the record and the terms signed for it survive, so the binding and the block do too.
- **Stalled funding sweep.** A self-funded registration SIPA stays off the activity feed behind its
  withdrawal row only while it needs nothing from the user; once its sweep has sat for the stuck
  clock (`isStuckSweep`, shared by front-core's feed and the wallet's exits) the deposit row returns
  with its manual sweep and recovery actions, and the feed re-emits on its own when that clock runs
  out.
- **Existing reservation.** A new ticket signup chooses its own name and account. A reservation belonging to another account is neither adopted nor abandoned. Reopening the ticket resumes its own registration. With an ordinary link the current reservation resumes as on any reload.
- **Claim rail.** A registered account claims a link on its own rail; the link's voucher pays for an
  account that has no rail yet, and it is required when the claim funds the registration.
- **Activity.** The burn shows as `@tag · Registration`. The claim seeds the burn's withdrawal
  record before the batch signs and marks it mined after (`seedRegistrationBurn`), so the activation
  surfaces read `submitted` from it at once and it is in the activity feed without a reload; a batch
  that did not go out fails or drops the record, and one broadcast without a receipt keeps its hash
  for the tracker. The burn spends from the recipient's account, so the recipient can release it by
  hand if no relayer does (see
  [Withdrawals](../bridge/withdrawals.md#relayed-release-and-self-finalization)). The record carries
  `intent: "registration"`: the link page's cash-out read (`useLinkWithdrawal`) skips it, so the
  visitor's signup stays on screen while the claim runs. The SIPA deposit record it funded is hidden
  from the feed while it needs nothing from the user; a failed or recoverable deposit, or one whose
  burn failed, is shown so its recovery actions are reachable. The record still drives the claim of
  the bridged remainder in the background.

## 5. Timeline

`batch mined → checkpoint proven → withdrawal released → SIPA holds 0.51 → wallet requests the sweep → relayer sweeps → registered → remainder claimed on L2`

Provers are independent and prove what pays; the prover tip the review commits is the lever for a
partial-epoch proof, and without one, or without a taker, the withdrawal waits for the epoch proof. A relayer of aztec-relay releases the
withdrawal from the request the batch made: the executor pays the fee jar its cut and sends the rest
to the SIPA. The wallet's deposit scan then owes the SIPA's broadcast again, which requests the sweep with a deposit receipt (§4.1). A relayer deploys and sweeps the SIPA, `register` runs, `NamePortal.notify`
fires and the registered rail opens on the watch the wallet already runs. The remainder's L1→L2
message is consumable once an L2 block takes it in; until the wallet claims it the hidden deposit
record sits at `pendingClaim`.

## 6. Security and privacy

| Threat                                           | Mitigation                                                                                                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Register an account nobody asked for             | The controller verifies the owner's bootstrap-key consent, unchanged from the deposit path                                                                                                 |
| Redeem one link for many waivers                 | Per-note nullifier stored server-side; a note proves only under its real class, which sets the escrow address that silos it, so naming another pair never gives it a second nullifier; one live reduced grant per ticket (migration 022); the registry's one name per owner                                                              |
| Lift a proof and redeem it under another key     | `owner` is a public input checked against the gated subject; the reduced NameClaim is signed only for the subject's own predicted account                                                  |
| Forge a note or use a non-paylink note           | Membership under a recent root, siloed to an address whose class is in the pair, in-circuit; the service admits only reviewed paylink classes, each in its own flavor's slot             |
| Server learns who paid whom                      | It sees root, threshold, token, the class pair, owner and a nullifier that never appears on chain                                                                                          |
| Server dates an older link                       | Accepted: a link under the current classes sends the current pair, so its public inputs are unchanged. For a link under an older class the service learns which older class its escrow uses, and so its flavor, which dates the link's creation to that class's deployment window. It still does not learn which link, its payer, its amount beyond the threshold, or the escrow |
| Waiver farming                                   | Threshold in-circuit, one waiver per escrow, per-subject rate limits, and every attempt still pays the 0.5 fee and the withdrawal fee                                                                                          |
| Email link forwarded; forwarder takes the waiver | Accepted: the prize is a waived tag price on a registration that still costs 0.5; the funds stay behind the zkJWT                                                                          |
| Observer links the claim to the tag              | Accepted: the claim's own transaction requests the burn's release, and the request's finalization data names the registration SIPA as the L1 recipient. Which paylink was claimed stays hidden. A sponsored controller entry point would remove this later |
| The merged claim puts the account beside the escrow spend | Accepted: the registration record's L2 address is public by design and the burn already pays the registration address, so the two separate transactions are joined anyway. The merged claim carries the calls of the two (§4.1), and the registration record is published later, by the broadcast that requests the sweep. `CLAIM_BATCHES_REGISTRATION_BROADCAST` switches it off |

## 7. Operating it

- **Sandbox.** `deploySandboxOxide` writes the earned schedule (`ACCOUNT_REGISTRATION_EARNED_FEE`
  at the sweep fee, `_MIN` at 0.15), `ACCOUNT_REGISTRATION_SWEEP_FEE`, `ACCOUNT_FREE_WAIVER_MAX=500`,
  the ticket schedule (`ACCOUNT_GOLDEN_TICKET_FEE` at the sweep fee, `_MIN=0`) and the golden ticket
  threshold into `account-service/.env.sandbox`; the token, node URL and paylink class ids come from
  the generated sandbox profile and the sandbox oxide manifest. The service does not migrate at
  boot: run `pnpm db:migrate` in `packages/backend/account-service` (migrations 021 and 022) and
  restart it after regenerating the env. Vite reads `ACCOUNT_SERVICE_TARGET` from `.env.local` so
  the sandbox service on 5060 is reachable through `/svc/account`.
- **Ticket schedule.** With tickets accepted, `ACCOUNT_GOLDEN_TICKET_FEE` must be above 0 and at
  least `ACCOUNT_REGISTRATION_SWEEP_FEE` (the least fee the service signs;
  `deploySandboxOxide` writes it), or the service refuses to boot; the earned schedule has its own
  guards (the fee at least the sweep, a positive minimum). A ticket row an earlier misconfigured
  service granted at 0/0 is refused at re-sign time with `reduced_schedule_invalid`; delete it from
  `terms_grants` (`reduced and fee = 0`) or use a new tag. The wallet refuses such a quote too.
- **Pausing.** Set `/obsidion/<tier>/account-service/ACCOUNT_GOLDEN_TICKET_PAUSED` to `1` in SSM
  (it is in `iac/secrets/manifest.json`, optional) and force a new deployment of the account
  service; unset or `0` resumes. Nothing on chain gates the ticket, so the service is the only
  switch. While paused, a visitor is offered the ordinary "Private" signup and the link is claimed
  on Home after it. A ticket signup the pause catches before its redeem goes on at the signed price
  with an inline notice (`paylink_ticket_paused`), its ticket marker dropped and the link kept
  stashed for Home; one whose ticket was redeemed before the pause keeps the ticket schedule, and
  one that already burnt is unaffected. Earned tags are untouched: they share the cap, not the gate.
- **Retired variables.** The service does not read `ACCOUNT_GOLDEN_TICKET_TOKEN`,
  `ACCOUNT_AZTEC_NODE_URL` or `ACCOUNT_GOLDEN_TICKET_CLASS_IDS`. The SSM loader still copies them
  into the environment when they exist, and the service ignores them; they cannot turn tickets on.
  Delete them from `/obsidion/<tier>/account-service/` once every running account-service task is on
  an image that does not read them: an older image with the threshold set refuses to boot without
  its token and node variables. Before setting the threshold on a tier, check that the profile
  version the service boots on has a `nodeUrl` the service can reach and `paylinkDirect` and
  `paylinkEmail` entries, and that its oxide deployment has a non-zero `l2Token`.
- **Threshold.** 3 token on the sandbox (`OXIDE_SANDBOX_GOLDEN_TICKET_THRESHOLD`). Boot fails unless
  it exceeds the burn `goldenTicketQuote` prices with no prover tip (0.71 with the default schedule and DAI's withdrawal fee).
  Boot also fails when tickets are configured without a RegistrationController or with
  `ACCOUNT_FREE_WAIVER_MAX=0`. The wallet checks the actual note against the burn before spending
  the ticket, and again before the burn.
- **Cost per recipient.** One voucher from the creator, which pays the claim's batch and its release request. From the link: the 0.5 signed fee, the withdrawal fee to the fee jar (0.2 for DAI), the committed prover tip if any, and 0.01 back. The sweep's request is paid on the rail that the deposit receipt opens.

## 8. Alternatives considered

| Option                              | Verdict                                                                                                                           |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| The link funds the SIPA (chosen)    | No upstream change, no operator key, the relayer is paid, farming costs the attacker more than us                                 |
| Sponsored controller entry point    | Follow-up. Removes the proven-checkpoint wait and the claim-to-tag link at the price of an oxide change and a funded operator key |
| Operator funds the SIPA             | Dropped. Our money and an L1 key for no gain over the link paying                                                                 |
| Fee waiver alone                    | Not enough. The floor is 0.5 and the recipient has nothing on L1                                                                  |
| Trust the origin instead of a proof | Dropped. A waiver anyone can claim is not a waiver                                                                                |
| Disclose the note to the server     | Dropped. `sender_hash` and the public registry would tell the server who paid whom                                                |
| Recursive zkJWT for email tickets   | Deferred. Buys recipient-only tickets at the cost of a full zkJWT proving pass                                                    |
