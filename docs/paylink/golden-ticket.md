---
title: Paylink golden ticket
description:
  How a paylink gets a stranger an account, their funds and a registered tag with no L1 deposit
status: current
---

# Paylink golden ticket

A paylink recipient with no zk.money account ends up with an account, the link's funds and a
registered tag without putting anything on L1. The link pays for all of it. The whole escrow exits
on the escrow's voucher to the recipient's registration SIPA on L1, where oxide's relayer sweeps it,
registers the name exactly as a deposit registration does, and bridges the rest back to the
recipient's account.

What keeps the registration cheap is a waiver. The wallet proves to the account-service, in a small Noir
circuit, that a real paylink of at least the threshold stands behind the signup and reveals nothing
else. The account-service answers with a reduced schedule of the ticket's own, out of the same cap
the campaign's earned tags draw on: the tag price falls to the relayer's sweep fee and the minimum
deposit to zero. No oxide contract change, no operator key, no relayer of ours.

Landed across #1665 (voucher-paid claim), #1692 (batch spike), #1694 (circuit), #1695
(account-service), #1696 (wallet redeem and slice), #1698 (sandbox end to end) and #1734 (browser
flow); the whole-escrow exit replaced the claim-plus-slice batch afterwards. Prerequisite reading: [`paylinks.md`](./paylinks.md) for the escrow lifecycle,
[`../bridge/withdrawals.md`](../bridge/withdrawals.md) for the L2→L1 exit and its tips.

## 1. The recipient's path

1. Open the link as a visitor with no account. The page asks the claim server whether this network
   issues tickets; when it does, "Receive to zk.money" stashes the link together with the advertised
   threshold and reduced schedule as a ticket-funded signup. A link stashed any other way is an
   ordinary link: it is claimed on Home after a normal signup and never spends a ticket.
2. Choose a tag, in the first of three modal steps over the payment (Figma 11118:53472). The claim
   server checks the name.
3. Create a passkey, from the welcome step that explains what the passkey does and how it is backed
   up (11118:53767). Inside `claimTag` the wallet reads the link's note, prices the registration
   from the advertised schedule and the live portal cut, and spends the ticket only when the note
   covers it; then it requests the NameClaim, which comes back on the reduced schedule with
   `reduced: true`.
4. The SIPA broadcast lands. The signup holds the welcome step until the relayer can see the
   registration SIPA.
5. Review the claim (11118:54014): the payment, its memo, the tag price waived, the network fee, the
   proving fee and what returns to the wallet once the tag registers, priced from the note the
   witness read. Nothing is spendable before that, and the review says so. Claim runs one voucher
   batch of three calls: the escrow burns its whole note to the SIPA (`claim_to_l1`), the
   broadcaster publishes the release operation and the batch publishes. The escrow is the batch's
   user and its own keys authorize the exit, so no account call rides it and no passkey prompt is
   needed at the claim; the SIPA's intent commits the return to the account, so the account is
   still the only place the money can land. An email link proves a zkJWT bound to the SIPA's
   Ethereum address here. The stash is cleared and the wallet opens. Close enters the wallet with
   the payment unclaimed; Home leads back to the claim.
6. The withdrawal is proven and finalized on L1, the relayer sweeps the SIPA and `register` runs
   with the reduced terms. The rest of the payment bridges back to the recipient as an L2 deposit,
   which the wallet's deposit sync imports. Home says "Registration pending" until the sweep and
   "Payment on its way" until the deposit is in the balance; the activity row for the exit says
   which leg the payment is on.

Steps 1 to 3 were already true for any signup; the ticket, the hold in step 4 and the exit in step 5
are what this design adds. A link below the threshold, one that cannot cover the registration, or a network
that stopped issuing tickets refuses the signup before the ticket is spent, with copy that names the
payment, so the recipient is never quoted a paid deposit their link cannot fund. Every other signup,
paid or campaign-waived, keeps its own path: no ticket, no broadcast hold, no leftover reservation
dropped.

## 2. What registration costs and what the waiver removes

`RegistrationController._checkPayment` needs the SIPA to hold `minDeposit + fee` with
`fee >= relayerFee`, and the relayer fee is `RegistrationSIPA`'s sweep fee, 0.5 token. Signed terms
can lower both figures for an entitled subject but a fee below the floor reverts with
`RegistrationController__FeeBelowRelayerFee`, so the cheapest registration is a SIPA holding 0.5
token that all goes to the relayer. The balance check beside it is `balance >= minDeposit + fee`.
Two further strict checks sit behind the sweep: the pool sweeps only above the fee, and the portal
credits only what exceeds its FPC funding cut. A SIPA holding exactly the floor therefore never
registers.

The ticket schedule is `fee = 0.5` (the sweep fee) and `minDeposit = 0` (`ACCOUNT_GOLDEN_TICKET_FEE` / `ACCOUNT_GOLDEN_TICKET_MIN`, those by default). It is not the earned schedule a campaign entitlement buys (`ACCOUNT_REGISTRATION_EARNED_FEE` / `_MIN`: the sweep fee plus a positive opening balance, 4.9 in total, asked for as 5): both come out of the one `ACCOUNT_FREE_WAIVER_MAX` cap, and the standard schedule (`fee 4.9`, `min 9.5`, asked for as 15) applies after it. The signed terms carry `ticket` beside `reduced`, and the wallet stores the ticket binding (`paylinkFunded`, the secret-free `paylinkId`, `paylinkBlocked`) with the terms: a reduced flag alone is an earned tag whose deposit is asked for, never a ticket whose burn is taken from the link. "Waived" means the signed fee equals the live sweep fee; a fee above it is shown as the tag's price.

## 3. The exit

The whole note leaves for the SIPA and pays two portal cuts on the way round: `OxidePortal` takes
`FPC_FUNDING_CUT` off the withdrawal that funds the SIPA (after the tips) and again off the return
deposit the sweep bridges back. `goldenTicketQuote` in `@obsidion/core/constants` prices the least
the note must exceed from the signed schedule and both cuts; front-core's `goldenTicketCoverage`
adds the tips and the note and prices what comes back:

```
floor       = registrationFloor({ fee, min }, depositCut)          // fee + max(min, depositCut + 1 wei)
sipaTarget  = max(floor, fee + depositCut + bridgeRemainder)
burn        = sipaTarget + withdrawalCut + processorTip + proverTip // the least the note must exceed
covers      = noteAmount > burn
sipaBalance = noteAmount - processorTip - proverTip - withdrawalCut // what the SIPA holds on release
immediate   = 0                                                    // nothing is spendable at once
eventual    = sipaBalance - fee - depositCut                       // what the sweep bridges back
```

`burn` is an eligibility line, not a price: a note above it leaves the SIPA above the controller's floor, the pool's fee check and the portal's cut check, and leaves at least the bridge remainder to come back. The deductions are flat, so `eventual` is what the earlier claim-plus-slice design left in the wallet at once plus its return, under the same terms.

| Part               | Amount                                                       | Goes to                                                        |
| ------------------ | ------------------------------------------------------------ | -------------------------------------------------------------- |
| Signed fee         | 0.5 (the sweep fee)                                          | Oxide's relayer, on sweep                                      |
| Return-deposit cut | `FPC_FUNDING_CUT`, read on chain                             | The FPC funder, when the sweep deposits the remainder          |
| Bridge remainder   | 0.01 (`GOLDEN_TICKET_BRIDGE_REMAINDER`), or what a minimum above the cut leaves | The recipient, as the L2 deposit the sweep bridges |
| Withdrawal cut     | `FPC_FUNDING_CUT`, read on chain                             | The FPC funder, when the withdrawal is finalized               |
| Processor tip      | 0.1 (`WITHDRAW_PROCESSOR_TIP`)                               | The withdrawal processor, deducted at finalization             |
| Prover tip         | 1 (`GOLDEN_TICKET_PROVER_TIP`)                               | Whichever prover proves the partial epoch, deducted at finalization |

With a 0.1 cut on each leg the note must exceed 1.81. A 3 DAI link leaves nothing in the wallet at once: the SIPA receives 1.80 after the tips and the first cut, the sweep pays 0.5 to the relayer, the portal takes 0.1 more and 1.20 comes back to L2 once the name registers. A signed minimum above the cut moves the eligibility line to `fee + min` and is funded once, never on top of the cut: at `min = 1` the note must exceed 2.70 and the same 1.20 returns from a 3 DAI link. On the sandbox harness the cut is set to 0.1 for the ticket fixture and 0 elsewhere; at 0 the line is 1.61.

Every price a ticket surface shows or acts on needs the live cut and, for the tag row, the live sweep fee: an unread cut prices nothing, so the pre-redemption check, the review's Claim and the pending step's claim all wait for it rather than assuming zero. A note equal to the line is refused. The wallet prices the exit three times: from the schedule `/domain/info` advertises before the ticket is spent, from the signed terms at the review, and again from the stored terms and the live cut as the batch is built (`registrationExit`), which refuses a registration no ticket bought, a blocked binding, missing terms, an unread cut, a note that does not cover, and a note on another deployment's token, since the SIPA is derived for this deployment's pool. The sdk's exit then refuses an escrow that holds anything but the amount the wallet priced (`expectedAmount`).

## 4. Components

### 4.1 The claim batch

`exitPaylinkWithVoucher` runs `[escrow.claim_to_l1, sipa_broadcaster.broadcast_l1_operation_2k, token.publish_da]` on the voucher rail with the escrow as the ClaimFPC user: three of the four calls `MAX_SPONSORED_CALLS` allows, on the deployed ClaimFPC class. The escrow's own keys, derived from the link, authorize the exit, so no account call rides the batch and no passkey signs it. The broadcast is the release operation the relayer discovers the withdrawal from under the `l1-operation` protocol, in the burn's own transaction, and the batch takes the deployment tuple the SIPA was derived for. The rail's policy is open (a single `ByAny` entry), so no policy leaf changes. The escrow note is spent in the same transaction, so the TEE attests one withdrawal of the whole note. The wallet passes the processor tip and `GOLDEN_TICKET_PROVER_TIP` explicitly: the exit helper defaults the prover tip to zero, which would leave the withdrawal waiting for the epoch proof.

The web flow asks for the exit explicitly through `claimSponsoredLink(..., { fundRegistration: true })`. In that mode a missing reservation, an unquoted tag, a note that cannot cover or a note on another deployment throw instead of silently crediting the whole note; an email link additionally passes `registrationExitProof`, which the flow calls with the SIPA once it is known. Ordinary link claims on Home pass no such option and claim on L2 as before; ordinary bearer cash-outs and registered-account exits are untouched.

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
artifact it just compiled through `packages/sdk/scripts/golden-ticket/generate-vk.mjs` and fails
when it cannot, so the pin follows the circuit; `node generate-vk.mjs --check` reports a pin that
fell behind without writing. The sdk mirror in `goldenTicket.ts` packs the same seven fields. Any
change to `PaylinkNote` means a recompile, a re-pin and a regenerated account-service fixture.

The owner is a public input and nothing more. A proof verifies only against the exact public inputs
it was made with, so a proof for one bootstrap key cannot be redeemed by another. The nullifier
lives in its own domain so it never matches the note's on-chain nullifier and cannot tie the waiver
request to the claim.

### 4.3 The witness

`buildGoldenTicketWitness` rebuilds the escrow from the link, reads the escrow's settled paylink
note through `PXE.debug.getNotes`, fetches the membership witness and header from the node, and
returns the ABI inputs, the public inputs, the unique note hash, the nullifier and the note's
amount. The wallet gates on the returned amount and the registration's minimum before proving in the browser with the
same bb.js machinery zkJWT uses.

`PXE.debug.getNotes` is the one note-preimage read the pinned `@aztec/pxe` exposes, on a public
field. Upstream marks it debug-only because a note layout is a contract's implementation detail;
here the escrow and its `PaylinkNote` are wallet-owned. The read runs inside the PXE serial job
queue with a real job id, behind the block sync and the escrow's own `sync_state`, so overlapping
wallet work serializes with it. `NotesFilter` and `NoteDao` type the call, so a rename at the next
repin fails `pnpm build`; the sandbox test pins the accessor and recomputes the unique note hash
from the ABI inputs alone. A note the PXE does not hold, a missing header, or a note without a
witness under the chosen block throws `GoldenTicketWitnessError` (`retryable`), before anything is
redeemed. The `@aztec/*` repin owner keeps the read building at every bump; the escrow owner
replaces it with an escrow utility returning the note, randomness, nonce and unique hash at the next
paylink escrow redeploy, since a new utility changes the class id and therefore every escrow address
and the circuit's class-id inputs.

### 4.4 Account-service

The ticket is a third entitlement beside the invite and past-user ones; the terms path does the
rest.

`POST /domain/golden-ticket { keyId, proof, root, blockNumber, owner, nullifier }`

Checks, each failing closed: the credential gate and the request ceiling (the route names no name,
so it never spends the name budget); `owner` equals the gated subject; `threshold`, `token` and
class ids from the service's own config; the node's header at `blockNumber` carries `root` and
`blockNumber` is within `ACCOUNT_GOLDEN_TICKET_ROOT_WINDOW` (200 blocks by default; boot refuses
anything but a base-10 non-negative integer, since NaN would age no root out and a negative window
would refuse the tip itself); the proof
verifies against the pinned key; the nullifier is unspent. The nullifier and the `paylink`
entitlement are written in one transaction (migration 021) with an insert that yields on conflict,
so two concurrent redemptions of one ticket resolve to one winner. A repeat with the same nullifier
and subject is `repeat`; a different subject is refused with `ticket_spent`.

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
(`ACCOUNT_REGISTRATION_SWEEP_FEE`, default oxide's pinned 0.5): the service refuses to boot
otherwise, refuses the sign with `reduced_schedule_invalid` (503) if an older row quotes such a
schedule, and never swaps it for the paid quote. Each signed terms object carries `reduced`, so the
wallet reads which schedule it got rather than inferring it from the amounts.

`GET /domain/info` advertises `goldenTicket.threshold` and `goldenTicket.schedule` (the ticket
schedule's `fee` and `minDeposit`, base units) so the wallet can size the exit before spending a
ticket. Signed terms say `ticket: true` beside `reduced` when a ticket bought them. Config is
all-or-none: `ACCOUNT_GOLDEN_TICKET_THRESHOLD`, `ACCOUNT_GOLDEN_TICKET_TOKEN`,
`ACCOUNT_GOLDEN_TICKET_CLASS_IDS` (direct then email) and `ACCOUNT_AZTEC_NODE_URL`; boot also
requires a RegistrationController, the manifest's `accountFactory` (the reduced sign predicts the
holder's OxideAccount against it, so a ticket redeemed without one could never be spent), a cap
above 0 and a threshold above the registration minimum (see section 7).
The node reads use the pinned Aztec client. For a gateway that requires authentication, set the shared `AZTEC_NODE_API_KEY` (`/obsidion/<tier>/common/AZTEC_NODE_API_KEY` in SSM); account-service loads it at startup and sends it on both the block-number and block-data requests. An open sandbox node needs no key.

`ACCOUNT_GOLDEN_TICKET_PAUSED=1` is the kill switch: the quartet and its boot guards stay, `/domain/info`
advertises `goldenTicket: null` and the route answers `503 ticket_paused` before it reads or spends
anything, while tickets already redeemed keep pricing their claims (the ticket store is built whether
or not tickets are accepted).
The deploy script computes the two class ids from the artifacts its own binary bundles; the wallet's
`paylinkClassIds` derives them from whatever artifacts its contract service serves. A deployment
whose profile serves different paylink artifacts than the configuring binary bundled therefore
quotes ids the proof cannot match, and every ticket is refused as `ticket_invalid` until the config
is regenerated.

Policy assumptions behind the binding, recorded here because they are not approved product
decisions: a bounded discounted offer; self-funded links are permitted; the first holder of a
forwarded email link may redeem its ticket (the funds stay behind the zkJWT); one ticket, one slot.

### 4.5 Wallet

- **Intent.** Only the visitor page turns a link into a ticket-funded signup, and only when the
  claim server advertises tickets: it stashes the link with the threshold and schedule
  (`stashTicketSignup`) and hosts the wizard with `ticketSignup`, which is what lets the wizard read
  the marker and hand the ticket to `claimTag`; any other mount of the wizard, and every other
  signup, ignores a marker left in the tab. The wizard takes the paylink services the claim needs
  (the token service and the enclave co-signer, which live in the wallet's asset layer) from its
  host, `PaylinkOnboardingScreen`: the link page mounts it inside that layer, and `/claim` mounts
  the layer only to resume a registration a link funds (`ClaimRoute`), so ordinary onboarding keeps
  running without it. The "Receive to zk.money" choice waits for the offer
  read (`/domain/info`) before it can be taken, so a slow read never sends an eligible visitor down
  the paid signup. A read that failed is not a confirmed absence: the choice offers a retry
  instead, and only a confirmed `null` (none configured, or paused) starts the ordinary signup.
  Leaving the page before the tag is claimed, by Close or by navigation, drops the
  ticket intent (nothing is committed yet) and keeps the link stashed for an ordinary claim on Home.
- **Passkey selection.** A new ticket signup creates a new passkey. It does not select an account from a generic key cache or a nameless wallet identity. Before opening the authenticator, the browser saves a creation attempt against the secret-free paylink ID and RP in localStorage. Account creation saves the credential ID, L2 address and requested tag before committing the session, so failure during key collection or account persistence still leaves a recoverable binding. An interruption before that checkpoint leaves an incomplete attempt: reopening it offers an explicit “Create another passkey” action and explains that the previous passkey may remain in the password manager. It never silently creates a second passkey. No redemption runs until the account binding is durable. The binding survives closing the wizard or browser; a different link creates its own account. Campaign handoff and ordinary account recovery keep their own selection rules.
- **Ticket resumption.** The pending screen selects the registration whose terms name the opened link and whose L2 address matches its saved account binding. An unrelated newer record does not replace it. If another account is active, the visitor first recovers the bound passkey; a session switch reloads the page before reading account stores or making a claim. The pending screen's status, retry and abandonment actions select that registration explicitly. A link with an existing pending registration resumes it without requesting another NameClaim.
- **Registration preflight.** The wallet checks the requested name and the selected account's existing registered name before redeeming the ticket. A taken name, an account that already owns another name, or a failed L1 read leaves the ticket unspent. Redemption then runs immediately before the NameClaim request so the quote includes the ticket entitlement.
- **Subject.** Every account-service call the signup makes carries the bootstrap subject as `keyId`,
  including in test mode where the HTTP gate is a pass-through. The ticket's entitlement and the
  NameClaim are then keyed by the same subject.
- **Order.** Ticket before the NameClaim inside `claimTag`, because the terms decide the SIPA's fee, so the intent hash and therefore the SIPA address the exit must target. Before the ticket is spent the wallet reads the note, prices the exit (`goldenTicketCoverage` with the advertised schedule and the live portal cut on both legs) and refuses a note that does not cover it.
- **Email proof.** The escrow's `claim_to_l1` checks the zkJWT caller against the Ethereum destination, so a ticket claim of an email link proves against the SIPA's address as a field (`obtainRegistrationExitProof`), never the account. The proof rides the same encrypted cache as an L2 claim's, keyed by that caller: an account-bound proof never serves the exit, the exit's proof never serves an L2 claim, and a resumed attempt for the same SIPA and link skips OAuth. The flow checks the proof's caller against the SIPA before the withdrawal record is seeded, and the sdk checks it again before anything is built.
- **Waived means the server said so.** `signedTermsWaiveTag` reads the signed terms' `reduced` flag;
  a server without the flag is read by its fee, which every reduced schedule sets below the tag
  price. An unpriced 0/0 quote is refused rather than treated as free. A paylink funds a
  registration only when the signed terms carry `ticket: true` (`signedTermsFundableByPaylink`; a
  server without the flag is read by a waived fee above zero, since a zero fee cannot sweep): an
  earned quote, whose minimum the link would also have to cover, is not the link's to fund.
- **Deposit rows.** A signed waiver's fee is the relayer's sweep, owed with the deposit even though
  the tag price is not: the rows show it as a network fee and the total includes it. A campaign hint
  over the chain schedule still waives the tag price alone.
- **Settlement re-checks the terms.** The exit to the SIPA runs only against terms that waive the tag and can sweep; a paid quote at settlement is refused with the same copy as at signup.
- **Hold for the broadcast.** A ticket-funded signup waits for the SIPA broadcast before the review
  step, and lands on the pending step with an automatic re-broadcast if it fails. Other waived
  signups keep their deferred broadcast and enter the wallet as before.
- **Review before the claim.** The third step shows the payment, the memo, the split and what returns once the tag registers, says that nothing is spendable before then and that the amount and the registration address are visible on Ethereum, and its Claim runs the batch; Close enters the wallet with the payment unclaimed. Home's hero then says "Claim your payment" while the link is still on the tab, "Registration pending" once the exit exists, "Payment on its way" once the name registered and until the return deposit is in the balance (`pendingRegistrationReturn`), and never asks for an L1 deposit a paylink is funding. The terms the ticket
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
  (`ticketActivation`) again at the click, and the burn itself refuses lapsed terms and an
  unpublished address (`registrationSlice`): a review whose reservation lapsed, whose address is not
  published or whose burn already went out shows why and offers the registration page instead of a claim, since the exit is irreversible and a plain claim would leave the name unfunded.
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
- **Activity.** The exit shows as `@tag · Registration`, for what the SIPA receives, with the gross, both tips and the cut on the record. The claim seeds the withdrawal record before the batch signs and marks it mined after (`seedRegistrationBurn`), so the activation surfaces read `submitted` from it at once, it is in the activity feed without a reload, and its manual finalization is offered like any other exit; a batch that did not go out fails or drops the record, and one broadcast without a receipt keeps its hash for the tracker. No L2 claim row is written: the exit's record is the activity row. It carries `intent: "registration"`: the link page's cash-out read (`useLinkWithdrawal`) skips it, so the visitor's signup stays on screen while the claim runs. The SIPA deposit record it funded is hidden from the feed while it needs nothing from the user and its funds are on their way; a failed, recoverable or recovered deposit, or one whose exit failed, is shown so its error, recovery actions or recovery details are reachable. The record still drives the claim of the bridged return in the background, and the feed row reads both records (`registrationReturn`) so it stays pending, saying which leg the payment is on, until that return is in the balance; a recovery on either leg reads as recovered, since a recovered exit never funded the SIPA and a recovered deposit no longer returns.

## 5. Timeline

`batch mined → checkpoint proven → withdrawal finalized → SIPA holds the note less tips and cut → relayer sweeps → registered → the rest claimed on L2`

Provers are independent and prove what pays; the prover tip is the only lever for a partial-epoch
proof, and without a taker the withdrawal waits for the epoch proof. The hosted processor finalizes
and deducts the tips. The relayer deploys and sweeps the SIPA, `register` runs, `NamePortal.notify`
fires and the registered rail opens on the watch the wallet already runs. The return's L1→L2 message settles a couple of L2 blocks later; until the wallet claims it the hidden deposit record sits at `pendingClaim`. The recipient can spend nothing until then: the whole payment, not a slice, takes the round trip, so the time to a spendable balance is the withdrawal's finalization plus the sweep and the import, where the earlier design credited most of the note at the claim.

## 6. Security and privacy

| Threat                                           | Mitigation                                                                                                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Register an account nobody asked for             | The controller verifies the owner's bootstrap-key consent, unchanged from the deposit path                                                                                                 |
| Redeem one link for many waivers                 | Per-escrow nullifier stored server-side; one live reduced grant per ticket (migration 022); the registry's one name per owner                                                              |
| Lift a proof and redeem it under another key     | `owner` is a public input checked against the gated subject; the reduced NameClaim is signed only for the subject's own predicted account                                                  |
| Forge a note or use a non-paylink note           | Membership under a recent root, siloed to an address whose class is a paylink class, in-circuit                                                                                            |
| Server learns who paid whom                      | It sees root, threshold, token, class ids, owner and a nullifier that never appears on chain                                                                                               |
| Waiver farming                                   | Threshold in-circuit, one waiver per escrow, per-subject rate limits, and every attempt still pays the relayer 0.5, both portal cuts and the tips                                                                         |
| Email link forwarded; forwarder takes the waiver | Accepted: the prize is a waived tag price on a registration that still costs 0.5; the funds stay behind the zkJWT                                                                          |
| Observer links the claim to the tag              | Accepted: the exit's L1 recipient is the registration SIPA and is public in the L2 log. Which paylink was claimed stays hidden. A sponsored controller entry point would remove this later |
| Observer learns the payment amount               | Accepted, and a cost the earlier slice design did not carry: the whole note is withdrawn to L1, so its amount is public on Ethereum and attributable to the registration SIPA, and the return deposit's amount with it. The review says so before the claim. A slice exit would hide the balance at the price of a wider FPC batch |

## 7. Operating it

- **Sandbox.** `deploySandboxOxide` writes the earned schedule (`ACCOUNT_REGISTRATION_EARNED_FEE`
  at the sweep fee, `_MIN` at 4.4), `ACCOUNT_REGISTRATION_SWEEP_FEE`, `ACCOUNT_FREE_WAIVER_MAX=500`,
  the ticket schedule (`ACCOUNT_GOLDEN_TICKET_FEE` at the sweep fee, `_MIN=0`) and the golden ticket
  quartet into `account-service/.env.sandbox`. The service does not migrate at
  boot: run `pnpm db:migrate` in `packages/backend/account-service` (migrations 021 and 022) and
  restart it after regenerating the env. Vite reads `ACCOUNT_SERVICE_TARGET` from `.env.local` so
  the sandbox service on 5060 is reachable through `/svc/account`.
- **Ticket schedule.** With tickets accepted, `ACCOUNT_GOLDEN_TICKET_FEE` must be above 0 and at
  least `ACCOUNT_REGISTRATION_SWEEP_FEE` (the sweep fee the RegistrationSIPA was deployed with;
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
- **Threshold.** 3 token on the sandbox (`OXIDE_SANDBOX_GOLDEN_TICKET_THRESHOLD`). Boot fails unless
  it exceeds the burn `goldenTicketQuote` prices at a zero cut (1.61 with the default schedule; the
  portal cut is read on chain by the wallet, not by the service). Boot also fails when tickets are
  configured without a RegistrationController or with `ACCOUNT_FREE_WAIVER_MAX=0`. The wallet checks
  the actual note against the burn at the live cut on both legs before spending the ticket, and again
  before the burn.
- **Cost per recipient.** One voucher use from the creator, 0.5 to the relayer, 0.1 to the processor, 1 to a prover, the portal's cut twice, and the rest of the note back. Our marginal cost is zero.

## 8. Alternatives considered

| Option                              | Verdict                                                                                                                           |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| The whole note funds the SIPA (chosen) | No upstream change, no operator key, no contract or FPC change, three calls on the deployed four-call FPC, the relayer is paid, farming costs the attacker more than us; the amount becomes public and nothing is spendable until the return lands |
| A slice funds the SIPA beside an L2 claim | The earlier design. Keeps most of the note private and spendable at once, but `[authorize_intents, claim, withdraw, publish_da]` fills the four-call FPC with no room for the release broadcast the relayer needs; adding it means a five-call FPC class, a redeploy and retiring the vouchers on the old one |
| Sponsored controller entry point    | Follow-up. Removes the proven-checkpoint wait and the claim-to-tag link at the price of an oxide change and a funded operator key |
| Operator funds the SIPA             | Dropped. Our money and an L1 key for no gain over the link paying                                                                 |
| Fee waiver alone                    | Not enough. The floor is 0.5 and the recipient has nothing on L1                                                                  |
| Trust the origin instead of a proof | Dropped. A waiver anyone can claim is not a waiver                                                                                |
| Disclose the note to the server     | Dropped. `sender_hash` and the public registry would tell the server who paid whom                                                |
| Recursive zkJWT for email tickets   | Deferred. Buys recipient-only tickets at the cost of a full zkJWT proving pass                                                    |
