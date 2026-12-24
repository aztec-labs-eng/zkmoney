---
title: L1 settled depth
---

# L1 settled depth

Why the backup passkey add counts an Ethereum block as settled once it is one block behind the tip,
reads the sweep again after the re-root instead of waiting deeper, and never waits for Ethereum
finality.

## The rule

`L1_SETTLED_DEPTH` in `@obsidion/core/constants` is 1. The backup add counts an Ethereum event once
its block is at least one block behind the latest block and the block's hash still matches: the
sweep of the deposit address, the install of the new key, a funding's release on the portal, and a
recovery. The sdk's `settledBlockNumber` derives the block number, the wallet reads the block in
wallet-features' `backupFlowDeps.ts`, and the rotation flow in `backupRotationFlow.ts` acts on it.

The sweep is the one read the add acts on irreversibly, so it is the one read again. Every resume of
a record at `swept` or later (`rerooted`, `moved`, `done`, or parked over one of them) reads the
sweep from the chain again, until the settled block is `L1_SWEEP_RECHECK_DEPTH` (32) blocks past the
sweep's block. The record's sweep keeps its block number and hash for this, plus a `recheck` mark:

- Unchanged: the sweep on the record is left as it is.
- Moved to another block: the record's block number and hash are patched.
- Gone: the record keeps the re-root and is marked `gone`. The tracker and the done screen say the
  network is confirming the backup again. Funds at the deposit address are the dropped sweep's and
  are not reported as stranded, and the salt the sweep needs stays on the record. The mark clears
  once the sweep is seen settled again.
- Deep: the sweep is still there once the settled block is 32 past its block. The watch ends and the
  salt is stripped.
- Lost: no sweep came by the time the settled block is 32 past the recorded block. The watch ends,
  and funds at the deposit address fall under the normal stranded rules: the record parks and the
  recovery is offered.

A sweep read at the latest block, the first one or one that landed again, counts only once it is
settled, so a one-block reorg never writes it. A read that fails writes nothing, and the step runs. The re-root is
never reverted: no path leads from `swept` or later back to `funded`.

The driver resumes a record every 15 seconds (`RESUME_POLL_MS`) while a step waits on the chain, and
also, whatever the step waits on, while the sweep is watched. Before the re-root, while the first
sweep is seen but not yet settled, it resumes every 5 seconds (`RESUME_POLL_SOON_MS`), since the
next block decides; the re-check keeps the 15-second poll.

Done keeps a record whose sweep is watched: no screen shows it, and the flow removes it once the
watch ends and nothing is held. If its sweep turns `lost` with funds at the address, it parks like
any finished record and the recovery screen shows again.

## Why this read matters

The add's one Ethereum operation installs the backup key, repoints the owner's L1 record to the
two-key address and tells the name portal. When the wallet sees it settled, it re-roots: it derives
the two-key account, commits the secret under the new signer set, rewrites the identity, and moves
every balance to the two-key account by L2 transfers. None of that can be undone. If Ethereum
dropped the install after the re-root, the wallet would run on a key set Ethereum does not hold
until the relayer's transaction lands again. It returns to the mempool, and the deposit it sweeps is
still there.

The funds stay the user's throughout: both accounts derive from the same secret, and the install is
the user's own signed operation, so a reorg cannot hand control to anyone else. The cost of a wrong
read is a mismatch between the wallet and Ethereum, not a loss. That is why a confirmation depth is
acceptable where a custody decision would need finality.

## Why not finality

Ethereum's `finalized` tag is the only guarantee: two epochs, 13 to 19 minutes after inclusion.
`safe` (the justified checkpoint) is 6 to 13 minutes. Both make the user wait after the key is
already on Ethereum. A relayer sweeps and installs off the latest block within a minute or two, and
the withdraw flow reads the latest block too. Decision of 2026-11-07: the add does not wait
on finality, and no wallet copy mentions it.

## Why one block and a re-check

A block D deep survives any reorg of D blocks or fewer, because a reorg of depth d replaces only the
last d blocks. A depth alone protects a read once, at the moment it is taken, so it has to be chosen
for the deepest reorg worth covering, and every block of it is a wait the user sits through.

The sweep does not need that, because a dropped sweep does not go away. The funds return to the
deposit address and the relayer's transaction returns to the mempool, still valid: it runs the same
intent to the same two-key address, so the re-root stays correct and only needs Ethereum to catch
up. The re-check watches for that for 32
blocks, and the status line says so while it does. A depth then only has to keep the read off the
latest block, where reorgs happen several times a day: one block.

What the blocks buy: at depth 1 the sweep counts about 12 seconds after it lands (the next block)
plus at most one 5-second poll. At depth 3 it was 36 seconds plus at most one 15-second poll.

What has been measured on Ethereum mainnet since the Merge (September 2022):

| Source                                                                                                                                                                         | Period                                | What it counts                                                          | Result                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [The second slot itch: statistical analysis of reorgs](https://ethresear.ch/t/the-second-slot-itch-statistical-analysis-of-reorgs/16333) (Nero_eth, ethresear.ch, 10 Aug 2023) | Every slot from the Merge to Aug 2023 | Reorgs by depth, from blocks seen on gossip that never became canonical | 1,410 reorgs: 1,406 of depth 1, 4 of depth 2 (slots 5528988, 5920525, 6366357, 6436520), none deeper           |
| [Goldsky, historical blockchain dataset](https://goldsky.com/blog/historical-blockchain-dataset-download) (counted 4 Nov 2026)                                                 | June 2023 to 3 Nov 2026               | Replaced block numbers per million, no depth                            | 1,615 (2023), 1,748 (2024), 1,178 (2025), 1,009 (2026 to 3 Nov): 0.10 to 0.17 % of blocks                      |
| [Etherscan, forked blocks](https://etherscan.io/blocks_forked) (read 8 Nov 2026)                                                                                               | Rolling                               | Forked blocks with a `ReorgDepth` column                                | Every recent row depth 1, about six a day                                                                      |
| [Exploring confirmation rules for Ethereum](https://www.circle.com/blog/exploring-confirmation-rules-for-ethereum) (Circle)                                                    | A six-day mainnet sample              | Reorged blocks by depth                                                 | 56 reorged blocks, deepest 2                                                                                   |
| [Ethereum reorgs after the Merge](https://www.paradigm.xyz/writing/ethereum-reorgs-after-the-merge) (Paradigm)                                                                 | Analysis                              | Why the depths are what they are                                        | A late block is reorged by the next proposer (depth 1); deeper needs a large validator share or a client fault |

Depth 1 is routine, several a day, so a read at the latest block would be wrong daily; one block
behind it is not. Depth 2 is rare, four in eleven months, and the re-check covers it for the sweep.
The re-check's bound, 32 blocks (one epoch and change, about six and a half minutes), is past every
measured reorg; deeper is a client fault only finality covers.

Rejected:

- 3, the earlier rule, one block past the deepest measured reorg: 36 seconds plus a poll for a
  protection taken once, where the re-check now watches the whole window.
- 6, the first figure, borrowed from Bitcoin's six confirmations: doubles the wait for no measured
  gain. Bitcoin's six is a probability argument about hash power; Ethereum's reorgs come from late
  blocks and proposer boost, which bound them at one or two.
- 0, what the withdraw flow's reads use: those reads only report status. The add acts on its read
  and cannot redo the re-root.

## Each read at depth 1

The same constant gates four reads. Only the sweep is re-checked; the others were reviewed for what
a wrong read at one block costs.

- Sweep: covered by the re-check above.
- Install (`readRotationFundability` reads `applied` at the settled block, `installedPatch` records
  it): the change ran through the entry point without this wallet's funding, so the transaction is
  the user's own, sent from another wallet. A dropped install returns to the mempool and lands
  again. A replaced one leaves this wallet re-rooted onto a two-key account whose second key is not
  installed. Not re-checked; this is the install path's residual.
- Release (`reconcileFundings` reads the portal spend and the balance at one settled block, checked
  by hash): a wrong read marks a funding `swept` early. The salt stays on the record while the sweep
  is watched, so even an attempt that finishes at once (nothing to move) keeps it for 32 blocks, and
  the deposit address's SIPA record keeps its message secret for good. No path loses funds.
- Recovery (`recoverySettled`, then `endRecovered`): a dropped recovery returns to the mempool and
  is included again. A replaced one leaves the rotation record `recovered` while the funds sit at
  the deposit address, recoverable through the SIPA record, which keeps `messageSecret` through
  recovery. The residual is a stale record, not lost funds.

## What the depth does not cover

The only deep reorg on record, seven blocks on 25 May 2022, came before the Merge from a client
split during the proposer-boost rollout
([write-up](https://barnabe.substack.com/p/pos-ethereum-reorg)). A client split can undo any small
depth, and a reorg deeper than the 32-block window after the watch closed is never seen; only
`finalized` covers those.

The install is not re-checked. Its residual, a replaced install after the re-root, leaves the wallet
on a two-key account whose second key Ethereum does not hold. The release's and the recovery's
residuals are the stale records above.

A relay request runs once, and the relayer that ran it does not run it again after a reorg. So a
dropped sweep whose transaction another one replaces ends the watch `lost` 32 blocks after the
recorded block. From there the stranded rules report the funds at the deposit address and offer the
recovery, with the salt kept until then and the SIPA record's secret for good.

Figures kept out of the table because they do not measure reorg depth: a January 2026 analysis of
EthPandaOps data ([gist](https://gist.github.com/reldothescribe/36a253c7b2b61abb92f89d1b2fdb32a6))
reports runs of up to 20 consecutive orphaned slots, a count that includes missed slots; BeaconScan
epoch pages list many forked blocks per epoch for the same reason.

## How to re-check

- [ethPandaOps Lab, consensus overview](https://lab.ethpandaops.io/ethereum/consensus/overview?t=1y):
  the Reorgs panel by depth over a chosen period. A browser app, not fetchable as text.
- [Etherscan, forked blocks](https://etherscan.io/blocks_forked): recent forked blocks with
  `ReorgDepth`. The list includes pre-Merge rows, so filter by date.
- [Forky](https://forky.mainnet.ethpandaops.io/): per-node `old_head_block` and `new_head_block` for
  one reorg. Clients can report different depths for the same head switch, so walk both heads to the
  common parent before trusting a deep figure.

If reorgs deeper than 32 blocks start to appear, raise `L1_SWEEP_RECHECK_DEPTH`. The settled depth
needs no raising for the sweep, since the re-check covers it; if the install's residual starts to
matter, the install is the next read to re-check.
