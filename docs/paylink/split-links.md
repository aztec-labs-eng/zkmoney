---
title: Split Links
---

# Split Links (`paylinkSplit`)

A split link is a **shared pot**: a fixed roster of 2–10 members contribute arbitrary amounts, any
number of times, and the pot pays out **once** — when a threshold of members have signed identical
per-member payout amounts. After expiry, an unsettled pot is reclaimed contribution-by-contribution.

> Source of truth: `packages/contracts/contracts/paylink/paylink_split/src/main.nr` and the note
> library `packages/contracts/contracts/libs/split_link_note/src/lib.nr`. SDK surface: the split
> methods on `packages/sdk/src/services/PaylinkService.ts`. Web UI (behind
> `VITE_ENABLE_SPLIT_LINKS`):
> `packages/web-wallet/src/features/paylink/{splitLink.ts, NewSplitLinkScreen.tsx, SplitLinkScreen.tsx}`.

## 1. Escrow shape

Same counterfactual, initializerless, key-derived escrow as the other flavours (`initHash = 0`, salt
0, address a pure function of the link's key material; flavor id 3 in the `(day, n, flavor)` key
nonce). The state generalizes from one note to four:

| State           | Kind                           | Holds                                                                 |
| --------------- | ------------------------------ | --------------------------------------------------------------------- |
| `config`        | `SinglePrivateImmutable`       | `members_hash`, packed `(threshold, member_count, expires_at)`, token |
| `pot`           | `SinglePrivateMutable`         | running `total` — the serialization point                             |
| `contributions` | `PrivateSet<ContributionNote>` | `{member_index, amount}` per contribution (refund accounting)         |
| `approvals`     | `PrivateSet<ApprovalNote>`     | `{member_index, proposal_hash}` per signature                         |
| `payouts`       | `PrivateSet<PayoutNote>`       | `{member_index, amount}` decided shares awaiting their pull           |

The config note commits to the roster with `members_hash = Poseidon2([SEP, ...members[10]])`; the
addresses themselves ride the **link fragment** (`members` codec field, type int 2) and every call's
private calldata — on-chain they never appear. All escrow-contract notes deliver
`MessageDelivery::onchain_constrained().with_sender(self.address)`, so anyone holding the link syncs
the full pot/approval/payout state without registering any member as a PXE sender. The escrow's
**token** notes are not self-tagged: a sponsored `fund` mints them tagged `(funder → escrow)`, so
opening a split link additionally registers one escrow tag secret per roster member
(`computeEscrowTagSecret` from the link's viewing key + the member address) — without those, another
member's PXE never discovers contributions it didn't make and `claim_payout` cannot spend them.

## 2. Lifecycle

1. **`setup(members[10], member_count, threshold, expires_at, token)`** — validates the roster
   (2–10, distinct, zero-padded), initializes config + pot(0), and manually emits the one-time
   private initialization nullifier. Moves no funds; the creator's seed contribution is a separate
   `fund` tx.
2. **`fund(members, funder, amount, authwit_nonce, transfer_nonce)`** — member-gated
   (`#[authorize_once("funder", ...)]`), any amount, repeatable. Replaces the pot note with
   `total + amount`, inserts a `ContributionNote`, and pulls the tokens (`transfer(funder → escrow)`
   behind the standard token authwit, same staging as a deposit). The pull's authwit hashes over
   `transfer_nonce` — fresh per contribution, since `authwit_nonce` must be zero on a self-call and
   a fixed nonce would make two identical `(funder, amount)` pulls collide on the consumed-authwit
   nullifier. Two concurrent contributions race the pot-note nullifier; the loser retries. Pure
   private — no public checks, so contributions stay cheap.
3. **`approve(members, approver, amounts[10], authwit_nonce)`** — signs
   `proposal_hash = Poseidon2([SEP, ...amounts])`. The nullifier is per `(member, proposal)`: a
   member can sign a _different_ proposal later (e.g. the pot moved), but never the same one twice.
4. **`distribute(members, executor, amounts[10], authwit_nonce)`** — pops `>= threshold` approval
   notes matching the hash, asserts distinct signer indices, **terminally pops the pot note**,
   asserts `sum(amounts) == pot.total > 0`, checks `now <= expires_at`, mints one
   `PayoutNote{member_index, amount}` per non-zero share, and pushes a deterministic settle
   nullifier (`Poseidon2([SETTLE_SEP, escrow])`) for off-chain status. The executor's own signature
   must already be on-chain — the UI sends `approve` first and `distribute` after it mines ("Sign &
   pay out" is two sequential txs for the threshold-th signer).
5. **`claim_payout(members, member, authwit_nonce)`** — pops the caller's `PayoutNote` and transfers
   the share (`escrow → member`). No expiry gate: a payout decided in time stays claimable forever.
6. **`refund(members, member, authwit_nonce)`** — post-expiry only (`now > expires_at`). Pops up to
   8 of the caller's own contribution notes per tx (call again for more), decrements the pot note,
   and transfers the sum back.

## 3. Why payouts are pulled, not pushed

`MAX_PRIVATE_CALL_STACK_LENGTH_PER_CALL = 8`: a distribute that fanned out 10 token transfers cannot
fit one private call. Minting payout notes costs no calls, keeps distribute's side-effect budget
flat, and sidesteps zero-amount transfers for zero-share members.

## 4. Safety invariants

- **One payout ever.** Distribute consumes the pot note; a second distribute has nothing to pop.
- **Exact-sum payouts.** `sum(amounts) == pot.total` — a contribution landing after signatures
  reverts the payout, and members re-sign against the new total. Nothing is ever stranded or
  over-paid.
- **Payout/refund exclusion.** Refund also needs the pot note (to decrement it) and is
  timestamp-gated to _after_ expiry while distribute is gated to _before_ — disjoint in both state
  and time. Funds reserved for unclaimed payout notes can never be refunded away.
- **No vote double-counting.** Per-`(member, proposal)` nullifiers plus a distinct-signer check
  across the popped approvals.
- **Membership everywhere.** Every entrypoint recomputes `members_hash` from calldata against the
  config commitment and resolves the caller's roster index.

## 5. Status derivation (off-chain)

`PaylinkService.getSplitLinkStatus` assembles the UI view: **settled** via the settle nullifier
(siloed, probed in the nullifier tree — same trick as `isPaylinkClaimed`), **pot / ledgers** via the
escrow's utility views (`sync_config`, `pot_total`, paged `view_contributions` / `view_approvals` /
`view_payouts`), **expired** by comparing `expires_at` from the config note. The web screen
recomputes the proposal hash client-side (`computeSplitProposalHash`) to count matching signatures
for the amounts being edited.

## 6. Fees

Split legs are **ClaimFPC-sponsored** (gasless), like the other flavours. Sponsorship is open — the
shipped policy's single `ByAny` entry matches any private, non-FPC call an eligible user batches
under the flat per-batch gas caps — so the split entrypoints needed no FPC-side registration: no
per-flavor policy entries or budgets, no redeploy. The web UI uses the sponsored methods
(`createSponsoredSplitLink`, `fundSponsoredSplitLink`, `approveSponsoredSplit`,
`distributeSponsoredSplit`, `claimSponsoredSplitPayout`, `refundSponsoredSplitLink`); the
token-moving legs (`fund`, `claim_payout`, `refund`) are TEE-attested like every asserted-token
spend, while the note-only legs (`setup`, `approve`, `distribute`) ride a plain ClaimFPC batch — no
token accounting exists for the TEE to sign. Every sponsored leg carries the member's FPC-caller
authwit intent over the escrow call, `setup` included even though `setup` has no authwit check: the
account's `authorize_intents` initializes an immutable note per intent-set hash, an empty intent set
hashes identically every time, and one account gets that slot exactly once — the escrow address in
the setup intent is what keeps a creator's second pot from colliding. The self-paid twins remain for
integration tests and non-sponsored callers.

## 7. Draft, join, deploy — how a pot reaches its members

A pot's roster is fixed on-chain at deploy, so the pot starts as a local DRAFT and nothing exists
on-chain until everyone has agreed to be in it. The whole lifecycle rides the existing XMTP
payment-request rail (`obsidion.xyz/payment-request:1.0`), which gains three optional pieces for
pots: an `invite: "split-pot"` marker on `request`, a `link` field carrying a paylink URL, and a
`request-accepted` lifecycle kind (joining needs no tx, so there is nothing to "fulfill").

1. **Draft** — the creator picks members from their CONTACTS only (tagged L2 rows; there is no
   free-address input, so every member already has a wallet and a resolvable XMTP binding). The
   draft (roster, threshold, seed) persists in localStorage (`potDraft.ts`); the Links page shows it
   as "waiting for members".
2. **Invite** — each member gets a `request` marked `invite: "split-pot"` (amount `"0"`). The
   creator persists one outgoing row per member (`pot-invite-<draftId>-<tag>`); the member's chat
   renders a "Pot invite" bubble with Join / Decline.
3. **Join** — Join sends `request-accepted` back; the receiver flips the creator's outgoing row to
   `accepted` (sender-binding-gated like every flip). The creator's draft screen shows live per-
   member state and stays editable — add or remove members, change the threshold — while invites are
   pending.
4. **Deploy** — enabled only when every member has joined. `setup` runs, and each member then
   receives the pot itself: a `request` whose `link` carries the `/link#<fragment>` URL, rendering
   an "Open pot" bubble in their chat. Delivery is best-effort per member; the success pane shows
   per-member outcomes and keeps the copyable URL as the fallback.

The pot view is member-only: a locked wallet is offered `/enter` with a `next` back to the pot, and
a non-member holding the URL gets a closed door — no pot data. There is no watch-only state and no
signup path from a pot link; membership is decided before the pot exists.

## 8. Known limits

- The pot view and all actions are member-only; a non-member holding the URL sees nothing.
- `distribute` requires the executor's approval to be mined first (two txs for the last signer).
- A refund tx pops at most 8 contribution notes; heavy contributors reclaim over multiple txs.
- Split links are excluded from `recoverPaylinks`' default flavour scan (the refund flow differs);
  recovery-by-master-secret is a follow-up.
- Nothing on-chain enumerates a wallet's pots (the roster rides the fragment). The web wallet's
  Links page (`/links`, `linkRecords.ts`) indexes every link this browser created or opened in
  localStorage — a convenience list, not recovery: losing the browser still means keeping the URL.
- The pot draft is browser-local: invites keep landing if the creator switches devices, but the
  draft (and so the deploy) lives where it was started.
