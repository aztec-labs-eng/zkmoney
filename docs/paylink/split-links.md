---
title: Split Links
---

# Split Links (`paylinkSplit`)

A split link is a **shared pot** (split the bill, a shared gift, a poker game): a fixed roster of
2–10 members contribute arbitrary amounts, any number of times, and the pot pays out **once**. Who
authorizes the payout is fixed at creation: in **multisig** mode a threshold of members sign
identical per-member payout amounts; in **creator-only** mode the creator (roster slot 0) decides
alone. Signatures are off-chain Schnorr signatures gossiped over XMTP; any member holding enough of
them submits the one payout tx. After expiry, an unsettled pot is reclaimed
contribution-by-contribution.

> Source of truth: `packages/contracts/contracts/paylink/paylink_split/src/main.nr` and the note
> library `packages/contracts/contracts/libs/split_link_note/src/lib.nr`. SDK surface: the split
> methods on `packages/sdk/src/services/PaylinkService.ts` and the signing helpers in
> `packages/sdk/src/services/paylink/potSigning.ts`. Web UI (behind `VITE_ENABLE_SPLIT_LINKS`):
> `packages/web-wallet/src/features/paylink/{splitLink.ts, potRoster.ts, NewSplitLinkScreen.tsx, SplitLinkScreen.tsx, PotJoinScreen.tsx}`.

## 1. Escrow shape

Same counterfactual, initializerless, key-derived escrow as the other flavours (`initHash = 0`, salt
0, address a pure function of the link's key material; flavor id 3 in the `(day, n, flavor)` key
nonce). The state generalizes from one note to three:

| State           | Kind                           | Holds                                                                       |
| --------------- | ------------------------------ | --------------------------------------------------------------------------- |
| `pots`          | `Map<slot, SinglePrivateMutable>` | one running `total` per roster slot, created by the first contribution, so members never contend for one note |

The config (roster and signing pubkeys hash, mode, threshold, member count, expiry, token) is not storage at all: it is the instance's `immutables_hash`, which the address commits to. Every entrypoint takes it as calldata and proves it against `get_contract_instance(this_address)` (`bound_config`), so a call stating any other config proves nothing. Nothing is set up on chain — the first contribution is the pot's first call.
| `contributions` | `PrivateSet<ContributionNote>` | `{member_index, amount}` per contribution (refund accounting)               |
| `payouts`       | `PrivateSet<PayoutNote>`       | `{member_index, amount}` decided shares awaiting their pull                 |

The config note commits to the roster AND each member's pot-signing pubkey in one hash,
`members_hash = Poseidon2([SEP, ...members[10], ...pk_x[10], ...pk_y[10]])`; the addresses and
pubkeys ride the **link fragment** (`members` / `signerPubkeys` codec fields, plus a display-only
`memberTags` list) and every call's private calldata — on-chain they never appear. All
escrow-contract notes deliver `MessageDelivery::onchain_constrained().with_sender(self.address)`, so
anyone holding the link syncs the full pot/payout state without registering any member as a PXE
sender. The escrow's **token** notes are not self-tagged: a sponsored `fund` mints them tagged
`(funder → escrow)`, so opening a split link additionally registers one escrow tag secret per roster
member (`computeEscrowTagSecret` from the link's viewing key + the member address) — without those,
another member's PXE never discovers contributions it didn't make and `claim_payout` cannot spend
them.

## 2. Payout authorization: one key per account, signatures off-chain

Each account has one **pot-signing key**: a Grumpkin scalar
`sha512ToGrumpkinScalar([masterSecret, "POTS"])` (`derivePotSigningKey`), so a restored wallet signs
again with no per-pot state. A member hands its pubkey to the creator when it joins (§7); the
creator commits it into the roster the link carries, which the address commits to.

A member approves a payout by signing, with `noir-lang/schnorr` v0.4.0 (Poseidon2 challenge, the
same scheme the FPC libs verify), the Field

```
msg = Poseidon2([4814, pot_address, chain_id, version, proposal_hash])
proposal_hash = Poseidon2([4811, ...amounts[10]])
```

The binding is deliberate: the pot address stops cross-pot replay (`proposal_hash` alone is
amount-only and identical across pots), and `chain_id`/`version` stop cross-network replay (the same
key material yields the same escrow address on testnet and mainnet). Within one pot a signature
stays valid until the pot moves: a second `distribute` is impossible (the pot slots are gone) and any
further funding fails the exact-sum check, so members re-sign against the new total. **A signature
cannot be retracted** before payout; a member who changes their mind can only fund the pot (which
invalidates every outstanding signature) or wait for expiry.

Signatures travel as the `pot-signature` XMTP message (§7) and are stored per device
(`PotSignatureStore`). Receivers verify before storing: the pot must be one this device holds a link
for, the sender's tag must bind (Registry) to both the DM peer and the roster address at the claimed
slot, the wire hash must match the amounts, and the Schnorr check must pass against the roster
pubkey. TS signs with `@aztec/foundation`'s `Schnorr` (bb.js) and the contract verifies with
`schnorr::verify_signature`; `libs/split_link_note` pins a TS-produced vector to keep the pairing
honest.

## 3. Lifecycle

1. **Mint** — no transaction. The creator derives the escrow keys, hashes the roster (2–10,
   distinct addresses, distinct on-curve pubkeys, zero-padded), the packed config (mode `0`
   multisig / `1` creator-only, which forces `threshold == 1`; threshold; member count; expiry) and
   the token into the instance's immutables, and the address follows. The link carries all of it.
   Every entrypoint below is handed the same values and proves them against the address
   (`bound_config`); a mismatch is "config does not match this pot".
2. **`fund(members, pk_x, pk_y, funder, amount, authwit_nonce, transfer_nonce)`** — member-gated
   (`#[authorize_once("funder", ...)]`), any amount, repeatable. Creates or replaces the funder's
   own pot slot with `total + amount`, inserts a `ContributionNote`, and pulls the tokens (`transfer(funder → escrow)`
   behind the standard token authwit, same staging as a deposit). The pull's authwit hashes over
   `transfer_nonce` — fresh per contribution, since `authwit_nonce` must be zero on a self-call and
   a fixed nonce would make two identical `(funder, amount)` pulls collide on the consumed-authwit
   nullifier. Each member replaces only their own slot, so two members contributing at once never
   race each other; a member racing themselves retries. Pure private — no public checks, so
   contributions stay cheap.
3. **Sign (off-chain)** — a member computes `msg` for the proposed amounts and Schnorr-signs it
   (`signPotProposal`). No tx, no passkey prompt. The signature is stored locally and sent to every
   other member as a `pot-signature` message; the first signature doubles as the proposal.
4. **`distribute(members, pk_x, pk_y, executor, amounts[10], funded[10], signatures[10][4], authwit_nonce)`** —
   `signatures[i]` is member i's `(s, e)` in the FPC libs' four-limb layout, all zero when absent.
   Every present signature must verify against the committed pubkey at its slot (a present signature
   at a padding slot reverts); multisig needs `>= threshold` of them, creator-only needs slot 0.
   Distinct signers are structural (one slot per member). Then the pot slots the executor names in
   `funded` (every member with a contribution on the ledger) are **terminally popped**,
   `sum(amounts) >= sum(popped slots)` and `sum(amounts) > 0` asserted, `now <= expires_at` checked
   when a slot was popped, and the shares paid. Anything the amounts carry beyond the slots comes
   from money the escrow holds outside them (§9); the token refuses the transfers if it is not
   there. A distribute that names no slot pays out only that outside money: no expiry gate, no
   settle nullifier, so it works before, after and instead of the slot payout, as often as money
   arrives. The shares are paid: with at most 8 non-zero shares each is transferred straight to its member in this tx (the
   escrow is the sender, so no member signs anything, and the executor's one authorization covers
   every share); a wider payout mints one `PayoutNote{member_index, amount}` per non-zero share for
   the member to pull. A slot payout pushes the deterministic settle nullifier
   `Poseidon2([SETTLE_SEP, address], 2)`, which is what the off-chain status probe reads. The
   executor need not be a signer.
5. **`claim_payout(members, pk_x, pk_y, member, authwit_nonce)`** — pops the caller's `PayoutNote`
   and transfers the share (`escrow → member`). No expiry gate: a payout decided in time stays
   claimable forever.
6. **`refund(members, pk_x, pk_y, member, authwit_nonce)`** — post-expiry only (`now > expires_at`),
   in either payout mode. Pops up to 8 of the caller's own contribution notes per tx (call again for
   more), decrements the member's own pot slot, and transfers the sum back.

## 4. Why payouts are pulled, not pushed

`MAX_PRIVATE_CALL_STACK_LENGTH_PER_CALL = 8`: a distribute that fanned out 10 token transfers cannot
fit one private call. Minting payout notes costs no calls, keeps distribute's side-effect budget
flat, and sidesteps zero-amount transfers for zero-share members.

## 5. Safety invariants

- **One payout ever.** Distribute pushes the settle nullifier, so a second one collides; the popped
  slots are gone too. `funded` is a hint: naming an empty slot fails the proof, and leaving a funded
  slot out shrinks the total the signed amounts must match, so that slot's money stays refundable to
  its member rather than paid out under a proposal that never counted it.
- **Exact-sum payouts.** `sum(amounts) == sum(slots)` — a contribution landing after signatures
  reverts the payout, and members re-sign against the new total. Nothing is ever stranded or
  over-paid.
- **Payout/refund exclusion.** Refund also needs the member's pot slot (to decrement it) and is
  timestamp-gated to _after_ expiry while distribute is gated to _before_ — disjoint in both state
  and time. Funds reserved for unclaimed payout notes can never be refunded away.
- **No vote double-counting.** One signature slot per roster member; a signature verifies only
  against the pubkey committed for that slot.
- **No replay.** The signed message binds pot address, chain id, and protocol version; a signature
  for pot A is invalid on pot B and on another network.
- **Membership everywhere.** Every entrypoint recomputes `members_hash` from calldata (addresses and
  pubkeys) against the config commitment and resolves the caller's roster index.
- **Nothing is keyed by the roster.** Every nullifier and note a pot emits is siloed by the escrow
  address, and the escrow address is a pure function of the creator's paylink master secret
  (`deriveDeterministicPaylinkKeys(masterSecret, day, n, flavor)`). Two creators opening pots over
  the same member set on the same day share no emission — nor does the sponsored batch that carries
  them: the ClaimFPC subscription nullifier is keyed by the creator's own L1 OxideAccount, and the
  account's `intents_hashes` slot is siloed by the acting account and keyed by an authwit hash that
  binds the escrow address (`computeOuterAuthWitHash(escrow, chainId, version, …)`). Pinned by
  `packages/sdk/test/paylink/split/two-creators.test.ts` (sponsored rail) and the two-creator case
  in `happy-path.test.ts` (self-paid).

## 6. Status derivation (off-chain)

`PaylinkService.getSplitLinkStatus` assembles the on-chain view: **settled** via the settle
nullifier (siloed, probed in the nullifier tree — same trick as `isPaylinkClaimed`), **pot /
ledgers** via the escrow's utility views (`sync_config`, `pot_total`, paged `view_contributions`,
`view_payouts`), **mode / threshold / expiry** unpacked from the config note. Signatures are NOT
part of it: the pot screen reads `PotSignatureStore` for the signatures this device knows (its own
plus those gossiped to it), groups them by `computeSplitProposalHash`, and shows the count with
per-member attribution. That count is **true but possibly incomplete** — a fresh device knows only
its own signature until XMTP re-syncs (history does re-sync per inbox, so this heals), and two
members can transiently disagree. There is no chain-derived approval ledger; the executor acts when
they hold enough. The screen keeps itself fresh with a visibility-gated poll (20 s, one refresh in
flight at a time) plus an immediate refresh on every signature landing and on return to the tab.

## 7. Fees

Split legs are **ClaimFPC-sponsored** (gasless), like the other flavours. Sponsorship is open — the
shipped policy's single `ByAny` entry matches any private, non-FPC call an eligible user batches
under the flat per-batch gas caps — so the split entrypoints needed no FPC-side registration. The
web UI uses the sponsored methods (`createSponsoredSplitLink`, `fundSponsoredSplitLink`,
`distributeSponsoredSplit`, `claimSponsoredSplitPayout`, `refundSponsoredSplitLink`); the
every leg spends the escrow's notes or pulls the funder's (`fund`, `distribute`, `claim_payout`,
`refund`), so each is TEE-attested like every asserted-token spend. Every sponsored leg carries the
member's FPC-caller authwit intent over the escrow call, which the `#[authorize_once]` entrypoints
consume. Signing costs nothing: it is a local operation. The self-paid twins remain for integration tests and non-sponsored callers.

## 8. Pick, seat, mint — how a split link reaches its members

A pot's address commits to every member's pot-signing pubkey, so a member is seatable once the
creator holds that key. Contacts made by handshake already carry it: the connect QR carries the
sharer's key (packet key `10`) and the connect-back carries the scanner's (`potSigningPubkey`), and
both land on the contact row. A roster of such contacts mints the moment the creator submits, with
nothing on chain until the first contribution, and each member receives the finished link. A member
the creator knows by tag alone has no key on file, so they are invited and seated when their join
delivers it; the pot then mints itself the moment the last of them is in, or the creator starts
without the stragglers, who are simply not in the roster. A key that arrives with a join is
remembered on the contact, so the next pot with that member needs no invite. The invite and join
messages ride the existing XMTP payment-request rail (`obsidion.xyz/payment-request:1.0`):

| Message                   | Extra fields                                                                                               |
| ------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `request` (invite)        | `invite: "split-pot"`, `potMode`                                                                           |
| `request-accepted` (join) | `signingPubkey` (the joiner's pot-signing pubkey), `joinerTag` (invite-link joins only)                    |
| `request` (share)         | `link` — the `/link#<fragment>` URL                                                                        |
| `pot-signature`           | `potAddress`, `proposalHash`, `amountsAtomic[]`, `memberIndex`, `senderTag`, `signature` (Schnorr `s ‖ e`) |

A pot also carries a **display name** ("Ski trip", "Flat bills"), on two unauthenticated carriers:
the link fragment (codec key `14`, `name`, beside `memberTags`) and the `potName` field on the
invite `request` and on `pot-signature`. The invite matters because invites go out while the pot is
still a local draft, before any link exists. Both cap the name at **48 UTF-8
bytes, not 48 characters**, and reject an empty or over-long one. The name is **never on chain**:
the config note is immutable and already committed to, so there is no contract support for it and
none is planned. It follows that a name is **not authenticated** — anyone who can rewrite a fragment
can rewrite its name, and a sender picks the `potName` on their own invite. The roster is what
binds.

1. **Draft** (only when someone picked has no key on file) — the creator picks a payout mode (members sign / creator decides) and members via the
   contact search (tagged L2 contacts, with an inline "add and invite" for an unknown @tag). The
   draft (roster, mode, threshold, seed) persists in the account's localStorage namespace (`potDraft.ts`); the Links page
   shows it as "waiting for members".
2. **Invite** — each picked contact gets a `request` marked `invite: "split-pot"` with the mode. The
   creator persists one outgoing row per member (`pot-invite-<draftId>-<tag>`); the member's chat
   renders a "Split link invite" bubble stating the mode, with Join / Decline. The draft also offers
   an **invite link** (`/join#<draftId>.<creatorTag>.<mode>`) for anyone not yet a contact.
3. **Join** — Join sends `request-accepted` back with the joiner's `signingPubkey`; the creator's
   receiver flips the outgoing row to `accepted` and stores the pubkey on it (sender-binding-gated
   like every flip). An invite-link join carries `joinerTag` too: the creator holds no row for that
   member, so the receiver creates an accepted row after checking the tag's Registry binding is the
   DM peer. Joined invites stay in both chats as a settled "Joined" bubble. The creator's draft
   shows live per-member state (contact invitees and link joiners, removable) and stays editable
   while invites are pending.
4. **Mint** — happens by itself the moment every member is seated, or on "Start without them"
   once at least two are. The link is minted from the roster (creator first; link joiners'
   addresses come from the Registry), and each member then receives
   the pot itself: a `request` whose `link` carries the `/link#<fragment>` URL, rendering an "Open
   split link" bubble in their chat. Delivery is best-effort per member; the success pane shows
   per-member outcomes and keeps the copyable URL as the fallback.
5. **Sign and pay out** — in multisig mode any member enters the amounts and signs (local); the
   signature goes to every other member (routed by the fragment's `memberTags`, else a contact with
   that address). Whoever holds `threshold` signatures sees "Pay out" and executes. In creator-only
   mode only the creator sees the editor; "Pay out" signs and executes in one step, and members see
   who decides.

The pot view is member-only: a locked wallet is offered `/enter` with a `next` back to the pot, and
a non-member holding the URL gets a closed door — no pot UI (the fragment itself is the read
capability). Every member next to an amount or a state is shown as "You", a contact's name + @tag,
the fragment's @tag, or a short address — never a bare index; the creator slot is marked.

## 9. Deposits by address

A pot can take money from outside `fund`, from any Ethereum wallet, through the same deposit
addresses the wallet hands out for an account — with the escrow as the L2 recipient and one address
family per member.

- **Derivation.** Member i's stealth secret is `poseidon2("pot", secret, members[i])` over the
  link's escrow secret (`potMemberStealthSecret`), and the stealth key is `deriveStealthKey` of
  that. The roster rides the link, so every holder derives every member's addresses. A member asks
  for one of their own on the pot screen; the gateway runs the account path's self-resolution with
  the escrow as `user`, the member's own L1 account as the recovery account, and the slot read off
  the escrow's `SIPA` events under that member's key. Each request is a fresh slot: nothing is
  pooled or cached for a pot.
- **Announcement.** The address is owed to the wallet's broadcast ledger like any deposit address
  (source `pot`, which names the link, the member and the slot), so the member's account broadcasts
  `notify_sipa_recipient` with the escrow as recipient under their own ClaimFPC subscription, one
  broadcast at a time, retried until it lands, across reloads. The `SIPA` event lands on the escrow,
  whose keys every link holder registers.
- **Attribution.** Every wallet matches the escrow's announced salts to members by replaying each
  member's slots over the last 60 days (`potDeposits.ts`, memoised on the event count and the day).
  The deposit sync pass then runs once per pot per member with announcements, with the escrow as
  recipient and that member's stealth key, so the records it leaves name the member. A settled
  sweep is parked with `store_deposit(…, recipient = escrow, …)` and consumed by the escrow's next
  spend. Nothing on chain ties a parked deposit to a member; the attribution is in every member's
  wallet, which is what makes a wrong payout proposal visible to all of them.
- **Paying out.** `getSplitLinkStatus` reports `held`, the escrow's `balance_of` in this PXE's
  view, parked deposits included. The payout editor targets `held`: its default amounts are each
  member's slot plus their deposits by address, with anything unmatched on the creator, and the
  signed amounts must equal `held`. After the slot payout, or after expiry, money that arrives by
  address pays out slotless through the same editor.
- **Recovery.** A member's pot addresses recover to an L1 account derived from that member's pot
  stealth secret, not from the announcing wallet: under the account recovery protocol the address
  commits to its recovery account, so this is what lets every link holder predict the same address
  and see the same deposit. Any link holder can derive that account's key, as they can the escrow's.
- **In the wallet.** An open pot always shows one address of the member's, kept in wallet storage
  per pot and member until funds reach it; the next view then derives a fresh one.

## 10. Known limits

- The wallet resolves the escrow's artifact through the config profile's `paylinkSplit` class pin
  (per-instance, class only, like the other paylink flavors). A profile that pins none serves the
  build's bundled artifact instead, so a profile predating pots still mints and opens them; links
  minted under an unpinned class reopen only on builds whose bundle still carries that class, until
  a profile pins it. The deployer's manifest slice and the sandbox profile generator both carry the
  pin; a hosted profile gains it on its next contracts deploy.
- The pot view and all actions are member-only; a non-member holding the URL sees nothing.
- The signature count is device-local and eventually consistent (§6); a member whose tag cannot be
  resolved (no contact, no fragment tag) does not receive signatures until they re-open the pot.
- A signature cannot be retracted before payout (§2).
- A refund tx pops at most 8 contribution notes; heavy contributors reclaim over multiple txs.
- Split links are excluded from `recoverPaylinks`' default flavour scan (the refund flow differs);
  recovery-by-master-secret is a follow-up. The pot-signing key itself restores with the master
  secret.
- Nothing on-chain enumerates a wallet's pots (the roster rides the fragment). The web wallet's
  Links page (`/links`, `linkRecords.ts`) indexes every link this account created or opened on this
  browser, under the account's localStorage namespace — a convenience list, not recovery: losing the browser still means keeping the URL.
  The same index is what tells the receiver which pots' signatures to verify and store.
- The pot draft is browser-local: joins keep landing if the creator switches devices, but the draft
  (and so the deploy) lives where it was started.
