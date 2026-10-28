---
title: Split Links
---

# Split Links (`paylinkSplit`)

A split link is a **pot**: an on-chain escrow a fixed roster of 2 to 10 members puts money into, and that pays out only on approved proposals. One generic pot serves every use (a trip, a flat, a poker night, a gift); uses differ only in data (goal, date, refund setting, savings, payments to non-members). Who approves is fixed at creation: in **multisig** mode `threshold` members sign; in **creator-only** mode the creator (roster slot 0) decides alone. Approvals are off-chain Schnorr signatures sent over XMTP; any member holding enough of them runs the proposal.

Payouts are **pushed**. Closing the pot sets each member's slot to their payout; anyone holding the link then pushes slots out, and a pushed slot only ever pays its own member. Nobody claims.

A pot either **saves** or holds DAI, fixed at mint. A pot that saves holds only zk-sUSDS: every add is a Sky stake that deposits into the sUSDS portal with the pot as recipient, and every payment out is a Sky unstake that deposits DAI into the DAI portal for the person paid (section 6). A DAI pot pays by transfer.

> Source of truth: `packages/contracts/contracts/paylink/paylink_split/src/main.nr` and the library `packages/contracts/contracts/libs/split_link_note/src/lib.nr` (pure rules and their nargo tests). SDK surface: the split methods on `packages/sdk/src/services/PaylinkService.ts` and `packages/sdk/src/services/paylink/potSigning.ts`. Test vectors: `packages/contracts/scripts/pot-vectors.ts`.

## 1. Escrow shape

Same counterfactual, initializerless, key-derived escrow as the other flavours (`initHash = 0`, salt 0, address a pure function of the link's key material; flavor id 3 in the `(day, n, flavor)` key nonce).

The config is not storage: it is the instance's immutables, which the address commits to.

```
members_hash    = Poseidon2([4810, members[10], pk_x[10], pk_y[10]])
immutables_hash = Poseidon2([4826, members_hash, config_data, token, arrival_portal])
config_data     = mode (byte 21) | threshold (22) | member_count (23) | expires_at (24..31)
```

Every entrypoint takes `members, signer_pk_x, signer_pk_y, config_data, token_address, arrival_portal` as calldata and proves them against `get_contract_instance(this_address)` (`bound_config`). Roster rules: 2 to 10 distinct non-zero members, distinct on-curve pubkeys, zero padding; creator-only forces `threshold == 1`. `expires_at` is the optional refund date (0 = none). The token must be non-zero.

- **A pot that saves:** `token` = the Sky deployment's zk-sUSDS, `arrival_portal` = the sUSDS portal.
- **A DAI pot:** `token` = zk-DAI, `arrival_portal = 0`. Minted when the profile has no Sky asset or its sUSDS portal is frozen ("Savings · coming soon"). `credit` and `push_out` revert, and out legs are refused.

The circuit cannot read the token's portal, so `arrival_portal` is trusted only after every wallet checks it against the token's public `portal_address` (the version gate).

| Storage | Kind | Holds |
| --- | --- | --- |
| `pots` | `Map<slot, SinglePrivateMutable<PotNote{total, closed}>>` | one claim per roster slot |
| `state` | `SinglePrivateMutable<PotStateNote{ended, actions}>` | lifecycle guard; `ended` is 0, ACTION_CLOSE or ACTION_REFUND |
| `contributions` | `PrivateSet<ContributionNote{member_index, amount}>` | display ledger and the "As added" basis |

Every note is owned by the escrow and delivered `onchain_constrained().with_sender(escrow)`, so anyone holding the link syncs the whole pot. A sponsored `fund` mints the escrow's token notes tagged `(funder -> escrow)`, so opening a pot also registers one escrow tag secret per roster member (`computeEscrowTagSecret`).

**Money in a pot.** A slot is a claim, not money. Before close it is what the member put in, net of approved debits; close sets it to their payout. In a pot that saves, slots and contributions are in sUSDS shares, and an arrival sits in its member's slot once credited. Outside money (deposits by address parked with `store_deposit(recipient = escrow)`, plain transfers) sits in no slot and leaves only through approved actions.

## 2. Proposals

Every action except `fund` and `push` is a **proposal**. Its hash binds every field; fields an action does not use are zero, so one layout serves every action:

```
proposal_hash = Poseidon2([
  [0]      4819,
  [1]      action,
  [2]      salt,
  [3]      valid_until,        // unix seconds, non-zero; also the tx expiry
  [4]      memo_hash,
  [5]      supersedes,         // an earlier proposal hash, or 0
  [6..8)   recipients[2],
  [8..10)  leg_amounts[2],
  [10..20) shares[10],         // CLOSE: payouts; REFUND: extras; SWEEP: late money per slot
  [20..30) debits[10],         // PAY only
  [30..34) out[4],             // l1_executor, user_payload_hash, amount, Poseidon2(meta); all 0 when none
  [34]     seen,               // CLOSE, REFUND, SWEEP: slots_total + actions * 2^128 (seen_state); else 0
], 35)

msg = Poseidon2([4814, pot, chain_id, version, proposal_hash])
```

Members sign `msg` with their account pot-signing key (`sha512ToGrumpkinScalar([masterSecret, "POTS"])`, `noir-lang/schnorr` v0.4.0, limbs `[s.lo, s.hi, e.lo, e.hi]`). `assert_approved` checks every present signature at its own slot (a signature at a padding slot reverts); multisig needs `threshold` of them, creator-only needs slot 0's.

| Code | Action | Entrypoint |
| --- | --- | --- |
| 1 | PAY | `pay` |
| 2 | CLOSE | `close` |
| 3 | REFUND | `close` |
| 6 | SWEEP | `sweep` |
| 7 | CANCEL | `cancel` |

Codes 4, 5 and 8 are retired; never reuse them. Each entrypoint hashes with its own action, so an approval signed for one never verifies at another.

**Out leg.** In a pot that saves, a proposal pays by one burn of zk-sUSDS through `OxideToken::withdraw(pot, l1_executor, user_payload_hash, amount, prover_tip = 0, meta)`: no legs, `amount <= SHARE_CAP`, a non-zero executor. A DAI pot pays by legs and its `out` is zero. The hash binds the executor and payload hash, so an approved out leg reaches only the destination its signers checked.

**Slot sum and action count.** CLOSE, REFUND and SWEEP rewrite every roster slot and revert unless the slots they read sum to `slots_total`. They also name `actions`, the count of approved actions run so far (`view_state`), and revert unless the state note still holds it. A credit or `fund` that lands between signing and running, or any approved PAY or SWEEP that runs first, makes the run revert instead of paying out against cash that has moved; the proposer proposes again. A SWEEP counts as an action, so two sweeps priced on the same state never both run.

**Replay.** Running a proposal pushes `Poseidon2([4820, proposal_hash, nhk_app])`, so it runs at most once; a new salt is a new proposal. The message binds pot, chain and version, so a signature never carries to another pot or network.

**Supersede and cancel.** A proposal may name one earlier proposal in `supersedes`; running it also pushes that one's nullifier, so the two can never both run. CANCEL is a proposal that only does that. Changing a proposal means signing a new one that supersedes the old.

## 3. Entrypoints

`fund(cfg, funder, amount, authwit_nonce, transfer_nonce)`: a member adds any amount of the pot's token, any number of times, until close. Adds to the funder's own slot (so members never race each other), inserts a `ContributionNote`, and pulls the tokens behind the token authwit (`transfer_nonce` varies the pull; `authwit_nonce` is zero on a self-call). Reverts once the slot is closed. In a pot that saves it pulls zk-sUSDS from the member's Savings balance.

`credit(cfg, member_index[4], leaf_index[4], amount[4])`: a pot that saves only. Credits up to `CREDIT_BATCH = 4` portal deposits, each to the member whose arrival salt it carries (section 6.1). Unused entries are all zero. No caller and no authwit: a credit only ever reaches the salt's slot.

`pay(cfg, executor, recipients[2], leg_amounts[2], debits[10], l1_executor, user_payload_hash, out_amount, meta, memo_hash, supersedes, salt, valid_until, signatures, authwit_nonce)`: subtracts the signed debits from the slots (`debit <= slot`). A DAI pot pays one or two legs to anyone. A pot that saves burns one out leg and `sum(debits) == out_amount`. Advances the state, so it reverts after close.

`close(cfg, executor, action, recipients[2], leg_amounts[2], shares[10], slots_total, actions, l1_executor, user_payload_hash, out_amount, meta, memo_hash, supersedes, salt, valid_until, pushes[10], inline_slot, min_out, ticket_valid_until, ticket_sig[4], signatures, authwit_nonce)`: ends the pot.

- CLOSE sets each roster slot to `shares[i]` (absolute). A DAI pot may pay legs to anyone; a pot that saves may burn one out leg.
- REFUND sets each slot to `slot + shares[i]`: the extras cover outside money. REFUND pays no legs and no out leg.
- Every roster slot is rewritten and marked closed, funded or not, so later `fund` and debits revert. The slots read must sum to `slots_total`, and the state note must still count `actions`.
- The state records the end, so later PAY, CLOSE and REFUND revert.
- Pushes the terminal nullifier `Poseidon2([4821, action, nhk_app])`.
- Not signed, because the money only goes to slot owners: `pushes` picks slots to pay out by transfer, and `inline_slot` (`MAX_MEMBERS` = none) runs one `push_out` on that slot's ticket. The inline push uses the burn fields (`l1_executor`, `user_payload_hash`, `meta`) with `min_out`, `ticket_valid_until`, `ticket_sig`, and needs `out_amount == 0`: one burn per close.

`sweep(cfg, executor, ended, recipients[2], leg_amounts[2], shares[10], slots_total, actions, …, pushes[10], …)`: after close, hands out money that arrived since. Checks the state note ended as `ended` and still counts `actions`, then counts itself; rewrites every roster slot (adding the shares onto the closed slots) against `slots_total`, and in a DAI pot pays legs to roster members only. A pot that saves takes no legs.

`cancel(cfg, executor, supersedes, salt, valid_until, signatures, authwit_nonce)`: spends `supersedes`. Works open or closed; reverts if the target already ran.

`push(cfg, pushes[10], nonce)`: anyone holding the link pays the chosen slots out by transfer. `nonce` is unused; a sponsored caller passes a fresh one so a repeat push is a new intent, not a replay of the account's intents note. Each pays `min(slot, TX_AMOUNT_CAP)` to `members[i]`; the rest stays for the next push. Open once the slot is closed, or once the refund date has passed (then it returns an open slot's money to its member). Pushing an empty slot pays nothing, so a second push is harmless. There is no caller argument: who runs it never changes where the money goes. A pot that saves uses it for dust: a slot under its owner's ticket minimum goes to the member as zk-sUSDS.

`push_out(cfg, slot, l1_executor, user_payload_hash, min_out, valid_until, meta, ticket_sig[4], nonce)`: a pot that saves only. Anyone holding the link burns one slot to the destination its owner signed (section 6.2). Checks the ticket against `signer_pk[slot]`, sets the tx expiry to `valid_until`, requires the slot closed or the refund date passed, burns `min(slot, SHARE_CAP)` and asserts it is at least `min_out`. An empty slot burns nothing. No caller and no authwit.

Utility views: `view_state() -> (live, ended, actions)`, `view_slots() -> (live[10], totals[10], closed[10])`, `view_contributions(page)`. After close, a non-zero slot total is a payout not yet pushed.

### Slot frames

Slot rewrites and pushes run in `#[only_self] settle_slots(start, kind, members[5], amounts[5], pushes[5], refund_date_passed, member_count, token)` frames of 5 slots. Close always runs the first frame and runs the second when the roster has more than 5 members; sweep and push run only frames with work. A frame is its own call, so a full close can rewrite all 10 slots and push every one of them inside the kernel's per-call limits.

## 4. Lifecycle

1. **Mint.** No transaction. The creator derives the escrow keys and builds the immutables; the link carries the config.
2. **Fund.** Members add money: a DAI pot by `fund` and deposit addresses (section 8), a pot that saves by arrivals and `credit` (section 6.1).
3. **Propose, approve, run.** A member composes a proposal and signs it; the signature goes to every member as a `pot-signature` message. Whoever holds the threshold runs it.
4. **Close or refund.** One approved CLOSE or REFUND ends the pot.
5. **Push.** The wallet that runs a close follows straight on with sponsored pushes until every slot is zero (a pot that saves: one `push_out` per tx, and `push` for a slot under its ticket minimum); any member's wallet that sees non-zero slots after close pushes them too. A push that fails because another wallet pushed the same slot is not an error: the pusher reads the slots again and carries on. The run itself has landed either way. A small DAI pot pays out inside the close tx through `pushes`.
6. **Late money.** An arrival credited after close lands on its adder's closed slot and goes back on the next push. Outside money that lands after close leaves through SWEEP, then push.

**Refund date.** `expires_at` is set only when the creator picks "Refund everyone" for a missed goal. After it, any member may push any open slot back to its member. Approved actions keep working after the date. Deposits by address come back only through an approved REFUND (extras = attributed deposits).

## 5. Invariants

- Each signed proposal runs at most once; a superseding proposal and its target never both run; each entrypoint hard-codes its actions.
- After close only `push`, `push_out`, `credit`, `sweep` and `cancel` run. `fund` and debits revert on closed slots; everything that advances the state reverts.
- REFUND gives each member at least their slot (read in-circuit) plus the signed extra.
- `push` and sweep legs pay roster addresses only; a pushed slot pays its own member, and a `push_out` burns only to the destination the slot's own key signed.
- Slots never go negative.
- **Backing (a pot that saves).** Every credit is a proven, never-credited deposit to the pot on its own portal and token, for its exact amount. Every debit, payout and push burns at most the slot it reduces, and `pay` burns exactly its debits. CLOSE, REFUND and SWEEP run only against the slot sum their signers saw. With signers excluding pending arrivals, `sum(slots) <= balance_of(pot)` holds.
- **Claims are not money.** The contract cannot read balances; the token rejects over-spend, so the last push from an over-committed pot reverts. Solvency is a signer-side rule, checked before Sign and again before Run. `pending` is the arrivals not yet credited (zero in a DAI pot), `cash = balance_of(pot) - pending` and `unattributed = cash - sum(slots)`. Pending arrivals are never shared out; they are credited to their adder after the proposal runs.
  - PAY: `cash - legs - out >= sum(slots after)`.
  - CLOSE: `legs + out + sum(shares) == sum(slots) + unattributed`.
  - SWEEP: `legs + sum(shares) == unattributed`.
  - REFUND: `sum(extras) <= unattributed`.

## 6. Pots that save

On by default in the new-pot form when the profile has a live Sky deployment; fixed at mint. Every move in and out of the pot is a Sky escrow run. There is no savings move, no auto-save and no unwind. Nothing in oxide changes: the pot uses `oxide_token_lib::deposit_message_hashing`, `oxide_lib::recipient_commitment` and the public Sky escrow pieces.

### 6.1 Arrivals and `credit`

A member adds from their balance with one L2 tx: their zk-DAI burns through the DAI deployment's withdrawal executor into a Sky Stake escrow, and `SkyEscrowFactory.deployAndExecute` deposits the sUSDS into the sUSDS portal with the pot as recipient. An L1 deposit ("From an Ethereum wallet") sends DAI to the same kind of escrow and lands the same way.

```
arrival_salt(i)    = Poseidon2([4823, nhk_app, i])                 // member i's deposit salt
arrival_message    = compute_deposit_message_hash(arrival_portal, chain_id, token, version,
                                                  arrival_salt(i), pot, amount, leaf_index)
arrival_nullifier  = Poseidon2([4824, arrival_message, nhk_app])
```

`nhk_app` is the pot's app nullifier hiding key, so only link holders can make or find an arrival. Per entry, `credit` checks `member_index < member_count`, proves `arrival_message` against the anchor block's L1 -> L2 root (witness oracle with `None`, so a deposit the token already consumed still proves), pushes `arrival_nullifier` (each deposit is credited once, ever), adds the amount to slot `member_index` open or closed (a closed slot stays closed), and inserts a `ContributionNote`. Entries for one member fold into one slot rewrite. A wrong member, portal, token, recipient, amount or leaf is a message no deposit made, so its proof fails.

### 6.2 Out legs and payout tickets

Every payment out burns zk-sUSDS through the Sky deployment's `SkyWithdrawalExecutor`, which redeems to DAI and runs an Unstake escrow that deposits into the DAI portal under the recipient's commitment. One burn per tx: the hosted relayer settles only the first withdrawal of a tx.

- **`SHARE_CAP = TX_AMOUNT_CAP * 4 / 5`.** The largest burn: covers a share price up to 1.25 under the DAI portal's per-deposit cap. `push_out` chunks with `cap_split_shares`; out legs must be at most it.
- **Approved out legs** (pay, close) carry `[l1_executor, user_payload_hash, amount, Poseidon2(meta)]` in the proposal hash. Every signer rebuilds the escrow and payload hash with oxide's public helpers before Approve (`checkPotOut`).
- **Paid by tag.** An approved out leg to someone outside the pot, or to a member with no fresh ticket, goes to the recipient's Registry L2 address under `pot-out-salt` and recovers to their Registry L1 account. Signers resolve the tag again before Approve. The run's wallet sends the salt in a `pot-paid` message, and the recipient's wallet claims the deposit. A member's tickets use other salts, so nothing is claimed twice. A tag the Registry does not resolve blocks the payment ("@x can't be paid yet: their name isn't registered.").
- **Payout tickets.** A permissionless push cannot be trusted with the L1 payload, so each member signs, with their pot key, the destination for their own slot:

```
ticket_msg = Poseidon2([4825, pot, chain_id, version, slot, l1_executor, user_payload_hash, min_out, valid_until], 9)
```

`push_out` verifies it against `signer_pk[slot]` and asserts the burn is at least `min_out`, so a pusher can neither redirect a slot nor burn it in fee-sized pieces. A ticket is reusable until `valid_until`, which is also the tx expiry.

`meta = buildWithdrawMeta({ recipient, sky })` is display only. All L1 tips come out of the moved money; `prover_tip` is 0. The L2 fee rides the executing member's ClaimFPC rail.

## 7. Roster trust

- A wallet shows fund or sign only after checking `members[me]` is the connected account and `signerPubkeys[me]` is its own pot key ("This pot has the wrong key for you.").
- Each member broadcasts a `pot-join` attestation: a Schnorr signature with its pot key over `Poseidon2([4822, pot, chain, version, slot, member, l1Account])`. "Add to the pot", Approve and Run stay locked until the wallet holds one from every slot for the same pot address ("Opens on its own when everyone has joined."). A creator who sent members different fragments produced different addresses, so the attestations never complete.
- **Published pot keys.** A creator can seat a member who has joined nothing yet. Each wallet publishes `{ bootstrap, chainId, pubkey, signature, keySignature }` to account-service (`/domain/pot-key`) on its first tap of a session: a self-signed POST, never a tx or a passkey prompt. `signature` is the bootstrap key's personal_sign over `potKeyPreimage(chainId, pubkey)`; `keySignature` is the pot key's signature over `obsidion/pot-key:1`, `[chainId, bootstrap]`. A reader seats the member at their Registry `l2Address` only if the signer is the Registry `bootstrapOwner` for their tag (the anchor every messaging gate uses) and the pot key's signature holds, so account-service can withhold a key but never forge one. The join attestation above still gates the pot. Group entries from a member who has not joined could be verified against the same key, but that needs per-message resolution and its own consent field, so groups still wait for the join.
- **The link is the pot's key.** The fragment gates every view key, nullifier and arrival salt: every member can read every slot, contribution and payout; outsiders without the link see nothing. Arrivals and payouts of a pot that saves leave a public L1 trail (amount, escrow, portal deposit) not linked to members. Share the link only with members.

**Pot-key domains.** Every message the account pot key signs is a fixed-length Poseidon2 hash with a registered separator, or a `canonicalHash` with its own `obsidion/...:N` domain:

| Domain | Use |
| --- | --- |
| 4810 | members hash (not signed) |
| 4814 | proposal approval message |
| 4819 | proposal hash |
| 4820 | proposal nullifier |
| 4821 | terminal nullifier |
| 4822 | join attestation |
| 4823 | arrival salt (not signed) |
| 4824 | arrival nullifier |
| 4825 | payout ticket |
| 4826 | immutables (not signed) |
| `obsidion/pot-sky-nonce:1` | a member's Sky escrow nonce (not signed) |
| `obsidion/pot-out-salt:1` | an outsider payment's recipient salt (not signed) |
| `obsidion/pot-out-recovery:1` | an outsider payment's recovery salt (not signed) |
| `obsidion/pot-settles-round:1` | memo binding for "Settle the group's tab in this payout" |
| `obsidion/group-pot:1` | a group's pot entry |
| `obsidion/pot-key:1` | a published pot key's signature over its chain and bootstrap |

4811, 4812, 4813, 4815, 4816, 4817 and 4818 are retired, as is `obsidion/pot-savings-secret:1`; never reuse them. Signature rows dedupe by `(potAddress, proposalHash, memberIndex)`, never by signature bytes.

## 8. Deposits by address

A DAI pot takes money from any Ethereum wallet through per-member deposit addresses with the escrow as the L2 recipient. A pot that saves shows a predicted Sky Stake escrow instead, whose run lands as an arrival (section 6.1). Member i's stealth secret is `poseidon2("pot", secret, members[i])`; the member's account broadcasts `notify_sipa_recipient` for the escrow; every wallet attributes announced deposits to members (`potDeposits.ts`) and parks them with `store_deposit(recipient = escrow)`. Nothing on chain ties a parked deposit to a member, so the attribution lives in every member's wallet, which is what makes a wrong proposal visible to all of them.

**Recovery (known issue).** A member's addresses recover to an account derived from `potMemberStealthSecret`, which every link holder can compute, so any member can recover pre-sweep deposits. The fix: each address recovers to that member's own Oxide L1 account from their `pot-join` attestation, and addresses are offered only once the attestation is held. Until it lands, SWEEP is not a threshold guard for outside money.

## 9. Budgets

Kernel limits per call frame (v5.2.0): 16 nullifiers, 16 note hashes, 16 logs, 8 private calls. On the sponsored rail the FPC is `msg_sender`, so `#[authorize_once]` adds an authwit nullifier and a static call to the executor's account. Gates from `bb gates --scheme chonk` on the current artifact; the ceiling is 2^19 = 524,288.

| Frame | Nullifiers | Note hashes | Logs | Calls | Gates |
| --- | --- | --- | --- | --- | --- |
| `fund` | 2 | 2 | 2 | 2 | 59,176 |
| `credit` (4 arrivals) | up to 8 | up to 8 | up to 8 | 0 | 334,538 |
| `pay` (2 legs or 1 out, 10 debits) | 14 | 11 | 11 | 3 | 317,708 |
| `close` | up to 6 | up to 2 | up to 2 | 1 + 2 frames + 2 legs or 1 burn | 88,717 |
| `settle_slots` (5 slots) | 5 | 5 | 5 | up to 5 pushes | 163,216 |
| `sweep` | 3 | 0 | 0 | 1 + 2 frames + 2 legs | 26,773 |
| `cancel` | 3 | 0 | 0 | 1 | 23,640 |
| `push` | 0 | 0 | 0 | 2 frames | 9,394 |
| `push_out` | 1 | 1 | 1 | 1 burn | 35,330 |

DA on the sponsored rail (cap 16,000 per batch): FPC entrypoint 640, `authorize_intents` 608, each slot rewrite 608, each contribution 600, each nullifier 32, each direct transfer about 2,370 (plus 1,696 for a new recipient), and 1,200 published for an attested burn (not measured). Measured on the sandbox's 10-member sponsored close: a push of 1 slot 5,888, of 2 slots 10,560 (8,864 when one recipient was paid before), the close with one inline push 11,296; an attested transfer publishes nothing beyond the base. Every payout push is priced with the new-recipient handshake, so a sponsored batched DAI push fits 2 slots, and a close fits a few inline pushes on a small roster. Self-paid, the tx's 64 logs bind first (measured on the sandbox: a push of n slots emits 4 + 7n logs), so a push fits 8 slots and a 10-member close 8 inline pushes. A Sky burn adds the withdraw (change note and logs) and two broadcasts (release on the Sky broadcaster, run on Main's), so `push_out` rides alone; a close with an out leg or inline push fits only when the wallet's estimate says so, which large rosters do not. A full `credit` is about 4 slot rewrites, 4 contributions and 8 nullifiers. The sponsored sandbox case fails if a batch costs more than the model says. The contract accepts any selection; the wallet's `estimatePotBatch` picks what fits and pushes the rest in follow-up batches.

## 10. Known limits

- The wallet resolves the escrow's artifact through the config profile's `paylinkSplit` class pin; a profile without one serves the bundled artifact. A link minted under another class does not open ("Made with another version.").
- **Portal freeze strands pot money.** Oxide's freeze refunds need an account-contract signature a pot cannot give, so slots, pending arrivals and unreleased burns past the freeze checkpoint cannot be refunded by the pot.
- **Liveness griefing.** Any link holder can land a credit that makes a live close or sweep revert on `slots_total`, or put two `push_out` burns in one tx so the second needs the owner's L1 release. Money is not lost; honest wallets propose again or release.
- The signature count a wallet shows is device-local and eventually consistent over XMTP.
- Nothing on chain enumerates a wallet's pots; the Links page indexes the pots this browser created or opened.
