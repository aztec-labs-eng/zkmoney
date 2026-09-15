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
SIPA on L1, where oxide's relayer sweeps it and registers the name exactly as a deposit registration
does.

What keeps the slice small is a waiver. The wallet proves to the account-service, in a small Noir
circuit, that a real paylink of at least the threshold stands behind the signup and reveals nothing
else. The account-service answers with the reduced schedule it already signs for entitled subjects:
the tag price falls to the relayer's sweep fee and the minimum deposit to zero. No oxide contract
change, no operator key, no relayer of ours.

Landed across #1665 (voucher-paid claim), #1692 (batch spike), #1694 (circuit), #1695
(account-service), #1696 (wallet redeem and slice), #1698 (sandbox end to end) and #1734 (browser
flow). Prerequisite reading: [`paylinks.md`](./paylinks.md) for the escrow lifecycle,
[`../bridge/withdrawals.md`](../bridge/withdrawals.md) for the L2→L1 exit and its tips.

## 1. The recipient's path

1. Open the link as a visitor with no account. The fragment is stashed for the signup.
2. Choose a tag. The terms sheet says the payment covers the account and shows the split instead of
   an L1 deposit address.
3. Create a passkey. Inside `claimTag` the wallet proves the ticket and redeems it, then requests
   the NameClaim, which comes back on the reduced schedule.
4. The SIPA broadcast lands. The wallet holds the signup modal until the relayer can see the
   registration SIPA.
5. One voucher batch of four calls: the account authorizes the two intents, the escrow claims, the
   token withdraws the slice to the SIPA, and the batch publishes. The account's address commits to
   its passkey, so it authorizes with that key and needs no setup call. An email link proves its
   claimer-bound zkJWT here. The stash is cleared and the wallet opens.
6. The withdrawal is proven and finalized on L1, the relayer sweeps the SIPA and `register` runs
   with the reduced terms. The remainder bridges back to the recipient as a small L2 deposit.

Steps 1 to 3 were already true for any signup; the ticket, the hold in step 4 and the burn in step 5
are what this design adds. A link below the threshold, or a network that issues no tickets, refuses
the signup with copy that names the payment, so the recipient is never quoted a paid deposit their
link cannot fund.

## 2. What registration costs and what the waiver removes

`RegistrationController._checkPayment` needs the SIPA to hold `minDeposit + fee` with
`fee >= relayerFee`, and the relayer fee is `RegistrationSIPA`'s sweep fee, 0.5 token. Signed terms
can lower both figures for an entitled subject but a fee below the floor reverts with
`RegistrationController__FeeBelowRelayerFee`, so the cheapest registration is a SIPA holding 0.5
token that all goes to the relayer. The balance check beside it is `balance >= minDeposit + fee`.
Two further strict checks sit behind the sweep: the pool sweeps only above the fee, and the portal
credits only what exceeds its FPC funding cut. A SIPA holding exactly the floor therefore never
registers.

The reduced schedule for a ticket is `fee = 0.5` (the sweep fee) and `minDeposit = 0`. The service
quotes it while `ACCOUNT_FREE_WAIVER_MAX` has room, and the standard schedule (`fee 10`, `min 5`)
otherwise.

## 3. The slice

The burn to the SIPA is `registrationSliceGross(minimum, fee, fundingCut)`:

| Part               | Amount                                                                | Goes to                                                        |
| ------------------ | --------------------------------------------------------------------- | -------------------------------------------------------------- |
| Signed minimum     | 0 under the reduced schedule                                          | Stays on the SIPA, bridged back                                |
| Signed fee         | 0.5                                                                   | Oxide's relayer, on sweep                                      |
| Portal funding cut | `OxidePortal.FPC_FUNDING_CUT`, read on chain (0 on the sandbox stack) | The FPC funder, on release                                     |
| Bridge remainder   | 0.01 (`GOLDEN_TICKET_BRIDGE_REMAINDER`)                               | The recipient, as the L2 deposit the sweep bridges             |
| Processor tip      | 0.1 (`WITHDRAW_PROCESSOR_TIP`)                                        | The withdrawal processor, deducted at release                  |
| Prover tip         | 1 (`GOLDEN_TICKET_PROVER_TIP`)                                        | Whichever prover proves the partial epoch, deducted at release |

On the sandbox that is 1.61 token out of the note; the SIPA receives 0.51 after tips, the relayer
takes 0.5, and 0.01 comes back to L2. The rest of the note stays with the new account as its opening
balance. The terms sheet shows the split as tag price (waived), network fee (sweep plus cut plus
processor tip) and proving fee. The reduced link carries no amount, so before the passkey the sheet
quotes the split without the "you'll receive" figure; a link that cannot cover the slice fails at
claim time with "this payment cannot cover the account deposit".

## 4. Components

### 4.1 The claim batch

`claimSponsoredPaylink(params, sponsor, { voucher: { withdraw }, withdraw })` runs
`[account.authorize_intents, escrow.claim, token.withdraw, token.publish_da]` on the voucher rail
with the escrow as the ClaimFPC user. That is four calls, which is `MAX_SPONSORED_CALLS`, so the
batch is full. The recipient's account contributes the first call, authorizing both intents under
one passkey signature: its address commits to that key, so it can sign before it is initialized and
the separate setup call the batch once carried is gone. The rail's policy is open (a single `ByAny`
entry), so no policy leaf changes. The claim's note is spent in the same transaction and oxide's
collector squashes it as transient, so the TEE attests the escrow spend and the burn. `withdraw` may
also ride a non-voucher claim, though a paylink signup always has a voucher because the account is
fresh.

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
escrow's layout by construction. When #1615 removed the note memo, the circuit was recompiled and
`GOLDEN_TICKET_VK_BASE64` re-pinned with `packages/sdk/scripts/golden-ticket/generate-vk.mjs`; the
sdk mirror in `goldenTicket.ts` packs the same seven fields. Any change to `PaylinkNote` means a
recompile, a re-pin and a regenerated account-service fixture.

The owner is a public input and nothing more. A proof verifies only against the exact public inputs
it was made with, so a proof for one bootstrap key cannot be redeemed by another. The nullifier
lives in its own domain so it never matches the note's on-chain nullifier and cannot tie the waiver
request to the claim.

### 4.3 The witness

`buildGoldenTicketWitness` rebuilds the escrow from the link, runs the escrow's `sync_note` utility
so the PXE settles the note, reads the note from the PXE's note store, fetches the membership
witness and header from the node, and returns the ABI inputs, the public inputs, the nullifier and
the note's amount. The v5 PXE has no public note query, so the store is read behind the class; a
public query is the upgrade path. The wallet gates on the returned amount before proving in the
browser with the same bb.js machinery zkJWT uses.

### 4.4 Account-service

The ticket is a third entitlement beside the invite and past-user ones; the terms path does the
rest.

`POST /domain/golden-ticket { keyId, proof, root, blockNumber, owner, nullifier }`

Checks, each failing closed: the credential gate and rate limiters `/sign` uses; `owner` equals the
gated subject; `threshold`, `token` and class ids from the service's own config; the node's header
at `blockNumber` carries `root` and `blockNumber` is within `ACCOUNT_GOLDEN_TICKET_ROOT_WINDOW` (200
blocks by default); the proof verifies against the pinned key; the nullifier is unspent. The
nullifier and the `paylink` entitlement are written in one transaction (migration 020) with an
insert that yields on conflict, so two concurrent redemptions of one ticket resolve to one winner. A
repeat with the same nullifier and subject is `repeat`; a different subject is refused with
`ticket_spent`.

`POST /domain/sign` then quotes the reduced schedule for that subject. A grant is sticky per name:
once a name has reduced terms they are re-signed with a fresh deadline and never re-quoted, so a
name granted under a misconfigured schedule keeps it until the row is removed.

Config is all-or-none: `ACCOUNT_GOLDEN_TICKET_THRESHOLD`, `ACCOUNT_GOLDEN_TICKET_TOKEN`,
`ACCOUNT_GOLDEN_TICKET_CLASS_IDS` (direct then email) and `ACCOUNT_AZTEC_NODE_URL`.
`GET /domain/info` advertises the threshold. The deploy script computes the two ids from the
artifacts its own binary bundles; the wallet's `paylinkClassIds` derives them from whatever
artifacts its contract service serves. A deployment whose profile serves different paylink artifacts
than the configuring binary bundled therefore quotes ids the proof cannot match, and every ticket is
refused as `ticket_invalid` until the config is regenerated.

### 4.5 Wallet

- **Subject.** Every account-service call the signup makes carries the bootstrap subject as `keyId`,
  including in test mode where the HTTP gate is a pass-through. The ticket's entitlement and the
  NameClaim are then keyed by the same subject.
- **Order.** Ticket before the NameClaim inside `claimTag`, because the terms decide the SIPA's fee,
  so the intent hash and therefore the SIPA address the burn must target.
- **Waived means below the tag price.** `signedTermsWaiveTag` treats any signed fee under the 10
  token tag price as a waiver, except an unpriced 0/0 quote. A 0 fee cannot sweep, so a 0/0 quote is
  refused rather than treated as free.
- **Settlement re-checks the terms.** The claim into the SIPA runs only against terms that waive the
  tag; a paid quote at settlement is refused with the same copy as at signup.
- **Hold for the broadcast.** A signup that skips the deposit gate waits for the SIPA broadcast
  before opening the wallet, and lands on the pending step with an automatic re-broadcast if it
  fails. This applies to every waived signup, not only paylink ones.
- **Existing reservation.** A visitor who already holds an unfunded reservation and arrives with a
  link sees "Claim your payment" on the pending sheet instead of a deposit address; a leftover
  reservation for another name is abandoned when they choose a different one.
- **Activity.** The burn shows as `@tag · Registration`. The SIPA deposit record it funded is hidden
  from the feed because the withdrawal row already tells the story; the record still drives the
  claim of the bridged remainder in the background.

## 5. Timeline

`batch mined → checkpoint proven → withdrawal finalized → SIPA holds 0.51 → relayer sweeps → registered → remainder claimed on L2`

Provers are independent and prove what pays; the prover tip is the only lever for a partial-epoch
proof, and without a taker the withdrawal waits for the epoch proof. The hosted processor finalizes
and deducts the tips. The relayer deploys and sweeps the SIPA, `register` runs, `NamePortal.notify`
fires and the registered rail opens on the watch the wallet already runs. The remainder's L1→L2
message settles a couple of L2 blocks later; until the wallet claims it the hidden deposit record
sits at `pendingClaim`.

## 6. Security and privacy

| Threat                                           | Mitigation                                                                                                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Register an account nobody asked for             | The controller verifies the owner's bootstrap-key consent, unchanged from the deposit path                                                                                                 |
| Redeem one link for many waivers                 | Per-escrow nullifier stored server-side; the registry's one name per owner                                                                                                                 |
| Lift a proof and redeem it under another key     | `owner` is a public input checked against the gated subject                                                                                                                                |
| Forge a note or use a non-paylink note           | Membership under a recent root, siloed to an address whose class is a paylink class, in-circuit                                                                                            |
| Server learns who paid whom                      | It sees root, threshold, token, class ids, owner and a nullifier that never appears on chain                                                                                               |
| Waiver farming                                   | Threshold in-circuit, one waiver per escrow, per-subject rate limits, and every attempt still pays the relayer 0.5                                                                         |
| Email link forwarded; forwarder takes the waiver | Accepted: the prize is a waived tag price on a registration that still costs 0.5; the funds stay behind the zkJWT                                                                          |
| Observer links the claim to the tag              | Accepted: the burn's L1 recipient is the registration SIPA and is public in the L2 log. Which paylink was claimed stays hidden. A sponsored controller entry point would remove this later |

## 7. Operating it

- **Sandbox.** `deploySandboxOxide` writes the reduced schedule (`ACCOUNT_WAIVED_REGISTRATION_FEE`
  at the sweep fee, `_MIN` 0), `ACCOUNT_FREE_WAIVER_MAX=500` and the golden ticket quartet into
  `account-service/.env.sandbox`. The service does not migrate at boot: run `pnpm db:migrate` in
  `packages/backend/account-service` and restart it after regenerating the env. Vite reads
  `ACCOUNT_SERVICE_TARGET` from `.env.local` so the sandbox service on 5060 is reachable through
  `/svc/account`.
- **A service running without the waived schedule** quotes reduced terms of 0/0. The wallet refuses
  them, the reservation is dropped, and the name keeps the 0/0 row: delete `terms_grants` rows where
  `reduced and fee = 0` or use a new tag.
- **Threshold.** 1 token on the sandbox (`OXIDE_SANDBOX_GOLDEN_TICKET_THRESHOLD`). It must clear the
  slice with room for the recipient to receive something.
- **Cost per recipient.** One voucher use from the creator, 0.5 to the relayer, 0.1 to the
  processor, 1 to a prover, the portal's cut, and 0.01 back. Our marginal cost is zero.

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
