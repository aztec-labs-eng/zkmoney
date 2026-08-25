---
title: Pots & Groups
---

# Pots & Groups

Status: SUPERSEDED (2026-08-25). The pooled-group design below was built and then removed: a group
is a shared ledger of real-world costs, not a pooled escrow. See [Groups](../paylink/groups.md) for
what shipped. Kept for the reasoning, and because the pooled model is a viable separate feature (a
kitty).

Original status: proposal (draft, untracked). Builds on the split-paylinks stack in
[split links](../paylink/split-links.md#1-what-a-split-link-is): roster, invite/join over XMTP,
per-account pot-signing keys, payout modes, and the two-host pot view.

## 1. Model

- **Pot** (exists today): members fund; one payout empties it, authorized by a threshold of
  member signatures or by the creator alone; unsettled money is reclaimable after expiry.
- **Group** (new): a long-running shared balance. Members contribute whenever; payouts are
  repeated and partial; the UI shows running totals per member (in, out, net) and for the group.
  No expiry. The group ends with an explicit, policy-authorized close.

Both share roster, invite/join (chat + `/join` link), signing keys, payout modes, contact picker,
member labels, live refresh, and the Links page.

## 2. Contract: `paylink_group`

A sibling of `paylink_split` in `packages/contracts/contracts/paylink/`, sharing
`libs/split_link_note`. Two deliberate departures from the pot, both because a group is not
terminal:

1. **The escrow's token balance is the truth; there is no pot note.** A payout transfers straight
   out of the escrow's token notes to each recipient (the shape `claim_payout` already uses).
   Contributions never contend with payouts or with each other. Ledger notes
   (`ContributionNote`, new `PayoutLedgerNote{member_index, amount, proposal_hash}`) exist for
   display; running totals are computed client-side.
2. **Replay protection by proposal nullifier, not exact-sum.** Each proposal carries a client
   salt; the signed message is `H(DST_GROUP, group_address, chain_id, version, proposal_hash)`;
   execution emits `nullifier(proposal_hash)`. A signed proposal executes at most once and needs
   no counter note. Concurrent payouts collide only on token-note selection (loser retries).

Entrypoints: `setup(members, signer_pubkeys, member_count, mode, threshold, token)`,
`contribute(members, funder, amount, authwit_nonce, transfer_nonce)`,
`payout(members, signer_pubkeys, executor, recipients, amounts, salt, signatures, authwit_nonce)`,
`close(...)` (a payout that also emits the group's terminal nullifier; further contributions
revert). Same payout modes as pots (creator-only reads slot 0's signature; multisig counts a
threshold). Utility views: `sync_config`, `view_contributions`, `view_payouts`, `is_closed`.

Discovery: payouts from the escrow leave change notes tagged by the sending account; the
per-member escrow tag-secret registration shipped for pots makes those visible to every member
and generalizes unchanged.

## 3. SDK

- New `paylinkType: "paylinkGroup"` (inline codec type int 3, keys flavor 4, tags + pubkeys as
  for pots), `EXPECTED_PAYLINK_CLASS_IDS.paylinkGroup`, `GroupPaylinkProcessor`.
- `PaylinkService`: `createGroup`, `contributeGroup`, `executeGroupPayout`, `closeGroup`,
  `getGroupStatus` (returns the ledger; totals derived in front-core). Sponsored twins ride the
  `ByAny` policy entry; no FPC change.
- `potSigning`: a distinct group DST; salt included in the proposal hash.

## 4. Wire and storage

- Invite and join messages gain `kind: "pot" | "group"`.
- `pot-signature` messages carry the salt with the proposal; `PotSignatureStore` is already
  escrow-scoped.
- New front-core pure helper: ledger -> running totals (per member in/out/net, group balance).

## 5. Web

- Links page becomes **Pots & Groups** with a create chooser; group rows show the balance.
- `GroupScreen` on the same two hosts (in-app `links/group#…`, direct `/link#…`): balance,
  per-member running totals, payout composer (recipients + amounts + Execute gated on threshold
  signatures), ledger, Close.
- Chat bubbles: "Group invite" / "Shared group". Activity: "Added to group" / "Group payout".

## 6. Sequence

1. Land the current split-paylinks push (foundation) and verify on the preview.
2. One agent fan-out, lanes as before: contract + nargo/sandbox tests -> SDK -> front-core -> web,
   docs and DESIGN.md §2.3 in lockstep. One contract rev, one class id, one preview cycle.

## 7. Open decisions (needed before step 2)

1. May a payout name a **non-member** recipient (a group paying a bill)? Default: members only.
2. Is **pro-rata to net contributions** the default for Close? Default: yes, with an explicit
   amounts override.
3. Do Pots later become "a Group with a single-payout-then-close policy" so one contract remains?
   Recommendation: defer until Groups have shipped.

## 8. Out of scope for v1

Individual "leave and take my net" (needs a per-member net proof and opens a griefing surface);
roster changes after setup; cross-group transfers.
