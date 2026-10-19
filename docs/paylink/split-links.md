---
title: Split Links
---

# Split Links (`paylinkSplit`)

A split link is a **pot**: an on-chain escrow a fixed roster of 2 to 10 members puts money into, and that pays out only on approved proposals. One generic pot serves every use (a trip, a flat, a poker night, a gift); uses differ only in data (goal, date, refund setting, savings, legs to non-members). Who approves is fixed at creation: in **multisig** mode `threshold` members sign; in **creator-only** mode the creator (roster slot 0) decides alone. Approvals are off-chain Schnorr signatures sent over XMTP; any member holding enough of them runs the proposal.

Payouts are **pushed**. Closing the pot sets each member's slot to their payout; anyone holding the link then pushes slots out, and a pushed slot only ever pays its own roster address. Nobody claims.

> Source of truth: `packages/contracts/contracts/paylink/paylink_split/src/main.nr` and the library `packages/contracts/contracts/libs/split_link_note/src/lib.nr` (pure rules and their nargo tests). SDK surface: the split methods on `packages/sdk/src/services/PaylinkService.ts` and `packages/sdk/src/services/paylink/potSigning.ts`. Test vectors: `packages/contracts/scripts/pot-vectors.ts`.

## 1. Escrow shape

Same counterfactual, initializerless, key-derived escrow as the other flavours (`initHash = 0`, salt 0, address a pure function of the link's key material; flavor id 3 in the `(day, n, flavor)` key nonce).

The config is not storage: it is the instance's immutables, which the address commits to.

```
members_hash    = Poseidon2([4810, members[10], pk_x[10], pk_y[10]])
immutables_hash = Poseidon2([4818, members_hash, config_data, token, savings_token])
config_data     = mode (byte 21) | threshold (22) | member_count (23) | expires_at (24..31)
```

Every entrypoint takes `members, signer_pk_x, signer_pk_y, config_data, token_address, savings_token` as calldata and proves them against `get_contract_instance(this_address)` (`bound_config`). Roster rules: 2 to 10 distinct non-zero members, distinct on-curve pubkeys, zero padding; creator-only forces `threshold == 1`. `expires_at` is the optional refund date (0 = none). `savings_token` is the Sky deployment's zk-sUSDS at mint time, or zero when the profile has no Sky asset; then `move_savings` reverts "no savings". The token must be non-zero.

| Storage | Kind | Holds |
| --- | --- | --- |
| `pots` | `Map<slot, SinglePrivateMutable<PotNote{total, closed}>>` | one claim per roster slot |
| `state` | `SinglePrivateMutable<PotStateNote{ended, actions}>` | lifecycle guard; `ended` is 0, ACTION_CLOSE or ACTION_REFUND |
| `contributions` | `PrivateSet<ContributionNote{member_index, amount}>` | display ledger and the "As added" basis |

Every note is owned by the escrow and delivered `onchain_constrained().with_sender(escrow)`, so anyone holding the link syncs the whole pot. A sponsored `fund` mints the escrow's token notes tagged `(funder -> escrow)`, so opening a pot also registers one escrow tag secret per roster member (`computeEscrowTagSecret`).

**Money in a pot.** A slot is a claim, not money. Before close it is what the member put in, net of approved debits; close sets it to their payout. Outside money (deposits by address parked with `store_deposit(recipient = escrow)`, plain transfers, savings returns) sits in no slot and leaves only through approved actions. Savings (`balance_of(pot)` on the savings token) sits in no slot either.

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
  [30..34) savings[4],         // SAVINGS_IN/OUT: l1_executor, user_payload_hash, amount, Poseidon2(meta)
], 34)

msg = Poseidon2([4814, pot, chain_id, version, proposal_hash])
```

Members sign `msg` with their account pot-signing key (`sha512ToGrumpkinScalar([masterSecret, "POTS"])`, `noir-lang/schnorr` v0.4.0, limbs `[s.lo, s.hi, e.lo, e.hi]`). `assert_approved` checks every present signature at its own slot (a signature at a padding slot reverts); multisig needs `threshold` of them, creator-only needs slot 0's.

| Code | Action | Entrypoint |
| --- | --- | --- |
| 1 | PAY | `pay` |
| 2 | CLOSE | `close` |
| 3 | REFUND | `close` |
| 4 | SAVINGS_IN | `move_savings` |
| 5 | SAVINGS_OUT | `move_savings` |
| 6 | SWEEP | `sweep` |
| 7 | CANCEL | `cancel` |
| 8 | SAVINGS_SETTING | none (off-chain only) |

Each entrypoint hashes with its own action, so an approval signed for one never verifies at another.

**Replay.** Running a proposal pushes `Poseidon2([4820, proposal_hash, nhk_app])`, so it runs at most once; a new salt is a new proposal. The message binds pot, chain and version, so a signature never carries to another pot or network.

**Supersede and cancel.** A proposal may name one earlier proposal in `supersedes`; running it also pushes that one's nullifier, so the two can never both run. CANCEL is a proposal that only does that. Changing a proposal means signing a new one that supersedes the old.

## 3. Entrypoints

`fund(cfg, funder, amount, authwit_nonce, transfer_nonce)`: a member adds any amount, any number of times, until close. Adds to the funder's own slot (so members never race each other), inserts a `ContributionNote`, and pulls the tokens behind the token authwit (`transfer_nonce` varies the pull; `authwit_nonce` is zero on a self-call). Reverts once the slot is closed.

`pay(cfg, executor, recipients[2], leg_amounts[2], debits[10], memo_hash, supersedes, salt, valid_until, signatures, authwit_nonce)`: pays one or two legs to anyone and subtracts the signed debits from the slots (`debit <= slot`). Advances the state, so it reverts after close.

`close(cfg, executor, action, recipients[2], leg_amounts[2], shares[10], memo_hash, supersedes, salt, valid_until, pushes[10], signatures, authwit_nonce)`: ends the pot.

- CLOSE sets each roster slot to `shares[i]` (absolute) and may pay legs to anyone.
- REFUND sets each slot to `slot + shares[i]`: the extras cover outside money, and a `fund` landing after signing is returned too. REFUND pays no legs.
- Every roster slot is rewritten and marked closed, funded or not, so later `fund` and debits revert.
- The state records the end, so later PAY, CLOSE, REFUND and SAVINGS_IN revert.
- Pushes the terminal nullifier `Poseidon2([4821, action, nhk_app])`.
- `pushes` is not signed: it picks slots to pay out in the same tx. The money only goes to each slot's member, so the executor choosing which is harmless.

`sweep(cfg, executor, ended, recipients[2], leg_amounts[2], shares[10], …, pushes[10], …)`: after close, hands out money that arrived since. Proves the terminal nullifier `ended` names, adds shares onto the closed slots, and pays legs to roster members only.

`move_savings(cfg, executor, action, closed, l1_executor, user_payload_hash, amount, meta, …)`: SAVINGS_IN burns pot-token cash, SAVINGS_OUT burns the savings token, each through `OxideToken::withdraw(pot, l1_executor, user_payload_hash, amount, prover_tip = 0, meta)`. With `closed == 0` it advances the state (so it reverts after close); SAVINGS_OUT may instead prove a terminal nullifier (`closed` = CLOSE or REFUND) and run after close, so savings are never stranded.

`cancel(cfg, executor, supersedes, salt, valid_until, signatures, authwit_nonce)`: spends `supersedes`. Works open or closed; reverts if the target already ran.

`push(cfg, pushes[10])`: anyone holding the link pays the chosen slots out. Each pays `min(slot, TX_AMOUNT_CAP)` to `members[i]`; the rest stays for the next push. Open once the slot is closed, or once the refund date has passed (then it returns an open slot's money to its member). Pushing an empty slot pays nothing, so a second push is harmless. There is no caller argument: who runs it never changes where the money goes.

Utility views: `view_state() -> (live, ended, actions)`, `view_slots() -> (live[10], totals[10], closed[10])`, `view_contributions(page)`. After close, a non-zero slot total is a payout not yet pushed.

### Slot frames

Slot rewrites and pushes run in `#[only_self] settle_slots(start, kind, members[5], amounts[5], pushes[5], refund_date_passed, member_count, token)` frames of 5 slots. Close always runs the first frame and runs the second when the roster has more than 5 members; sweep and push run only frames with work. A frame is its own call, so a full close can rewrite all 10 slots and push every one of them inside the kernel's per-call limits.

## 4. Lifecycle

1. **Mint.** No transaction. The creator derives the escrow keys and builds the immutables; the link carries the config.
2. **Fund.** Members add money; deposit addresses add outside money (section 8).
3. **Propose, approve, run.** A member composes a proposal and signs it; the signature goes to every member as a `pot-signature` message. Whoever holds the threshold runs it.
4. **Close or refund.** One approved CLOSE or REFUND ends the pot.
5. **Push.** The wallet that runs a close follows straight on with sponsored batched pushes until every slot is zero; any member's wallet that sees non-zero slots after close pushes them too. A small pot pays out inside the close tx through `pushes`.
6. **Late money.** Money that lands after close leaves through SWEEP (or a post-close SAVINGS_OUT, then SWEEP), then push.

**Refund date.** `expires_at` is set only when the creator picks "Refund everyone" for a missed goal. After it, any member may push any open slot back to its member. Approved actions keep working after the date. Deposits by address come back only through an approved REFUND (extras = attributed deposits).

## 5. Invariants

- Each signed proposal runs at most once; a superseding proposal and its target never both run; each entrypoint hard-codes its actions.
- After close only `push`, `sweep`, `cancel` and SAVINGS_OUT on the closed path run. `fund` and debits revert on closed slots; everything that advances the state reverts.
- REFUND gives each member at least their slot (read in-circuit) plus the signed extra.
- `push` and sweep legs pay roster addresses only; a pushed slot pays its own member.
- Slots never go negative.
- **Claims are not money.** The contract cannot read balances; the token rejects over-spend, so the last push from an over-committed pot reverts. Solvency is a signer-side rule, checked before Sign and again before Run, with `cash` = pot-token `balance_of(pot)`, `pending` = non-zero slots after close, `savings` = net value of the savings position:
  - PAY: `cash + savings - legs >= sum(slots after) + pending`, and `cash >= legs` at Run.
  - SAVINGS_IN: `cash - amount` covers `pending` and the cash open proposals reserve.
  - CLOSE and SWEEP: `savings == 0` (else a SAVINGS_OUT goes first) and `legs + sum(shares) == cash - pending`.
  - REFUND: `cash >= pending + sum(slots) + sum(extras)`.

## 6. Savings

On by default when the pot has a savings token; otherwise the row reads "Savings · coming soon".

- **In.** SAVINGS_IN burns the pot's DAI to Main's `PlainWithdrawalExecutor`; the relayer releases and runs `SkyEscrowFactory.deployAndExecute`; sUSDS lands in the sUSDS portal under `recipientCommitment = poseidon2(salt, pot)`, and each member's sync parks it with `store_deposit(pot)` on zk-sUSDS.
- **Out.** SAVINGS_OUT burns zk-sUSDS to the Sky executor; DAI lands in the DAI portal under the pot's commitment and is parked the same way.
- `meta = buildWithdrawMeta({ recipient: escrow, sky })`, so every member rebuilds the move from the `Withdraw` event. Salts come from `deriveSkyEscrowSalts(potSavingsSecret, nonce)`, with `potSavingsSecret = canonicalHash("obsidion/pot-savings-secret:1", [linkSecret])`. `TX_AMOUNT_CAP` bounds each burn; larger moves split over several proposals.
- All L1 tips come out of the moved money. `prover_tip` is 0. The L2 fee rides the executing member's ClaimFPC rail.
- **Recovery trust.** An escrow's recovery key can send its balance anywhere and can back-run the release, so it is never derived from the pot secret. If the proposer can approve alone, the recovery account is the proposer's own Oxide L1 account ("If this move stalls, @x can recover it."); otherwise it is the zero address, which no signature recovers ("If this move stalls, it waits until it can run.").
- **Signer checks.** Before Approve, a wallet rebuilds the escrow from the wire inputs and refuses unless the payload hash, executor, recipient commitment, recovery account, meta hash and savings token match, and each tip is at most a fresh quote plus 10%.
- **Setting.** The live setting is the fragment's initial value, overridden by the highest-`seq` threshold-approved SAVINGS_SETTING proposal (`memo_hash = Poseidon2([on ? 1 : 0, seq])`; on a tie, off wins). While on, wallets auto-save idle cash in rounded buckets at most daily, and stop 3 days before a refund date and bring savings home.

## 7. Roster trust

- A wallet shows fund or sign only after checking `members[me]` is the connected account and `signerPubkeys[me]` is its own pot key ("This pot has the wrong key for you.").
- Each member broadcasts a `pot-join` attestation: a Schnorr signature with its pot key over `Poseidon2([4822, pot, chain, version, slot, member, l1Account])`. "Add to the pot", Approve and Run stay locked until the wallet holds one from every slot for the same pot address ("Opens on its own when everyone has joined."). A creator who sent members different fragments produced different addresses, so the attestations never complete.
- **The link is the pot's key.** The fragment gates every view key and nullifier: every member can read every slot, contribution, payout and savings move; outsiders without the link see nothing. Savings moves leave a public L1 trail (amount, escrow, portal deposit) not linked to members. Share the link only with members.

**Pot-key domains.** Every message the account pot key signs is a fixed-length Poseidon2 hash with a registered separator, or a `canonicalHash` with its own `obsidion/...:N` domain:

| Domain | Use |
| --- | --- |
| 4810 | members hash (not signed) |
| 4814 | proposal approval message |
| 4818 | immutables (not signed) |
| 4819 | proposal hash |
| 4820 | proposal nullifier |
| 4821 | terminal nullifier |
| 4822 | join attestation |
| `obsidion/pot-savings-secret:1` | savings salt secret (not signed) |
| `obsidion/pot-settles-round:1` | memo binding for "Settle the group's tab in this payout" |
| `obsidion/group-pot:1` | a group's pot entry |

4811, 4812, 4813, 4815, 4816 and 4817 are retired; never reuse them. Signature rows dedupe by `(potAddress, proposalHash, memberIndex)`, never by signature bytes.

## 8. Deposits by address

A pot takes money from any Ethereum wallet through per-member deposit addresses with the escrow as the L2 recipient. Member i's stealth secret is `poseidon2("pot", secret, members[i])`; the member's account broadcasts `notify_sipa_recipient` for the escrow; every wallet attributes announced deposits to members (`potDeposits.ts`) and parks them with `store_deposit(recipient = escrow)`. Nothing on chain ties a parked deposit to a member, so the attribution lives in every member's wallet, which is what makes a wrong proposal visible to all of them.

**Recovery (known issue).** A member's addresses recover to an account derived from `potMemberStealthSecret`, which every link holder can compute, so any member can recover pre-sweep deposits. The fix: each address recovers to that member's own Oxide L1 account from their `pot-join` attestation, and addresses are offered only once the attestation is held. Until it lands, SWEEP is not a threshold guard for outside money.

## 9. Budgets

Kernel limits per call frame (v5.2.0): 16 nullifiers, 16 note hashes, 16 logs, 8 private calls. On the sponsored rail the FPC is `msg_sender`, so `#[authorize_once]` adds an authwit nullifier and a static call to the executor's account. Gates from `bb gates --scheme chonk` on the current artifact; the ceiling is 2^19 = 524,288.

| Frame | Nullifiers | Note hashes | Logs | Calls | Gates |
| --- | --- | --- | --- | --- | --- |
| `fund` | 2 | 2 | 2 | 2 | 59,176 |
| `pay` (2 legs, 10 debits) | 14 | 11 | 11 | 3 | 317,111 |
| `close` | 5 | 1 | 1 | 1 + 2 frames + 2 legs | 54,340 |
| `settle_slots` (5 slots) | 5 | 5 | 5 | up to 5 pushes | 163,063 |
| `sweep` | 3 | 0 | 0 | 1 + 2 frames + 2 legs | 26,620 |
| `move_savings` | 4 | 1 | 1 | 2 | 53,998 |
| `cancel` | 3 | 0 | 0 | 1 | 23,640 |
| `push` | 0 | 0 | 0 | 2 frames | 9,260 |

DA on the sponsored rail (cap 16,000 per batch): FPC entrypoint 640, `authorize_intents` 608, `publish_da` 600 to 1,200 (TEE batches), each slot rewrite 608, each direct transfer about 2,370 (plus 1,150 for a new recipient). So a sponsored batched push fits about 4 slots, and a close fits a few inline pushes on a small roster. The contract accepts any selection; the wallet's `estimatePotBatch` picks what fits and pushes the rest in follow-up batches.

## 10. Known limits

- The wallet resolves the escrow's artifact through the config profile's `paylinkSplit` class pin; a profile without one serves the bundled artifact. A link minted under another class does not open ("made with another version").
- The signature count a wallet shows is device-local and eventually consistent over XMTP.
- Nothing on chain enumerates a wallet's pots; the Links page indexes the pots this browser created or opened.
