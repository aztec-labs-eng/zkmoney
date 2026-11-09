---
title: L1 settled depth
---

# L1 settled depth

Why the backup passkey add counts an Ethereum block as settled once it is three blocks behind the
tip, instead of waiting for Ethereum finality.

## The rule

`L1_SETTLED_DEPTH` in `@obsidion/core/constants` is 3. The backup add counts an Ethereum event once
its block is at least that many blocks behind the latest block and the block's hash still matches:
the sweep of the deposit address, the install of the new key, a funding's release on the portal, and
a recovery. The sdk's `settledBlockNumber` derives the block number, the web wallet reads the block
in `backupPasskeyRuntime.ts`, and the rotation flow in `backupRotationFlow.ts` acts on it.

## Why this read matters

The add's one Ethereum operation installs the backup key, repoints the owner's L1 record to the
two-key address and tells the name portal. When the wallet sees it settled, it re-roots: it derives
the two-key account, commits the secret under the new signer set, rewrites the identity, and moves
every balance to the two-key account by L2 transfers. None of that can be undone. If Ethereum
dropped the install after the re-root, the wallet would run on a key set Ethereum does not hold
until oxide's relayer sweeps the deposit again, which it does on its own because the deposit is
still there.

The funds stay the user's throughout: both accounts derive from the same secret, and the install is
the user's own signed operation, so a reorg cannot hand control to anyone else. The cost of a wrong
read is a mismatch between the wallet and Ethereum, not a loss. That is why a confirmation depth is
acceptable where a custody decision would need finality.

## Why not finality

Ethereum's `finalized` tag is the only guarantee: two epochs, 13 to 19 minutes after inclusion.
`safe` (the justified checkpoint) is 6 to 13 minutes. Both make the user wait after the key is
already on Ethereum. Oxide's relayer sweeps and installs off the latest block within a minute or
two, and the withdraw flow reads the latest block too. Decision of 2026-11-07: the add does not wait
on finality, and no wallet copy mentions it.

## Why three blocks

A block D deep survives any reorg of D blocks or fewer, because a reorg of depth d replaces only the
last d blocks. The depth to choose is therefore the deepest reorg worth covering.

What has been measured on Ethereum mainnet since the Merge (September 2022):

| Source                                                                                                                                                                         | Period                                | What it counts                                                          | Result                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [The second slot itch: statistical analysis of reorgs](https://ethresear.ch/t/the-second-slot-itch-statistical-analysis-of-reorgs/16333) (Nero_eth, ethresear.ch, 10 Aug 2023) | Every slot from the Merge to Aug 2023 | Reorgs by depth, from blocks seen on gossip that never became canonical | 1,410 reorgs: 1,406 of depth 1, 4 of depth 2 (slots 5528988, 5920525, 6366357, 6436520), none deeper           |
| [Goldsky, historical blockchain dataset](https://goldsky.com/blog/historical-blockchain-dataset-download) (counted 4 Nov 2026)                                                 | June 2023 to 3 Nov 2026               | Replaced block numbers per million, no depth                            | 1,615 (2023), 1,748 (2024), 1,178 (2025), 1,009 (2026 to 3 Nov): 0.10 to 0.17 % of blocks                      |
| [Etherscan, forked blocks](https://etherscan.io/blocks_forked) (read 8 Nov 2026)                                                                                               | Rolling                               | Forked blocks with a `ReorgDepth` column                                | Every recent row depth 1, about six a day                                                                      |
| [Exploring confirmation rules for Ethereum](https://www.circle.com/blog/exploring-confirmation-rules-for-ethereum) (Circle)                                                    | A six-day mainnet sample              | Reorged blocks by depth                                                 | 56 reorged blocks, deepest 2                                                                                   |
| [Ethereum reorgs after the Merge](https://www.paradigm.xyz/writing/ethereum-reorgs-after-the-merge) (Paradigm)                                                                 | Analysis                              | Why the depths are what they are                                        | A late block is reorged by the next proposer (depth 1); deeper needs a large validator share or a client fault |

Depth 1 is routine, several a day. Depth 2 is rare, four in eleven months. Depth 3 has not been
measured. Three is one block past the deepest measured reorg. It costs 36 seconds plus at most one
15-second poll (`RESUME_POLL_MS`), after the sweep itself has landed, so the add stays under a
minute past the relayer.

Rejected:

- 6, the first figure, borrowed from Bitcoin's six confirmations: doubles the wait for no measured
  gain. Bitcoin's six is a probability argument about hash power; Ethereum's reorgs come from late
  blocks and proposer boost, which bound them at one or two.
- 2: covers the measured data with no margin.
- 0, what the withdraw flow's reads and oxide's relayer use: those reads only report status, or are
  redone by a cursor that rewinds up to 64 blocks on a reorg. The add acts on its read and cannot
  redo the re-root.

## What the depth does not cover

The only deep reorg on record, seven blocks on 25 May 2022, came before the Merge from a client
split during the proposer-boost rollout
([write-up](https://barnabe.substack.com/p/pos-ethereum-reorg)). A client split can undo any small
depth; only `finalized` covers it. A record saved `swept` or `installed` is not re-checked against a
later reorg, so the depth is the whole protection. The accepted residual: a reorg deeper than three
blocks after the re-root leaves the wallet on a key set Ethereum has to re-land.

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

If depth-3 reorgs start to appear, raise the constant to keep one block of margin. If the wait
proves too long, 2 still covers every measured case.
