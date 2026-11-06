---
title: Holdings and moves
---

# Holdings and moves

A holding is a bridge of the pinned deployment that the wallet shows beside Main: a `yield` holding holds a vault's shares (Savings), a `spot` holding holds a token (Invest). A move carries funds between a holding and its base, Main's bridge or, for a yield holding on a spot base, that spot holding's. It is a withdrawal from the source bridge into the deployment's `MultiStepExecutor`, whose route converts the funds, runs the holding's terms step and deposits the result into the destination portal. The burn and its release are the ones in [Withdrawals](withdrawals.md#the-burn); this page covers how holdings are found and how a move is tracked.

The engine is in `packages/front-core`: the stores in `src/engine/`, the flows and tasks in `src/core/services/moves/` and `src/core/services/holdings/`. The routes, quotes and burn reads are in the sdk's `src/oxide/holdings/`. No code names a vault or an asset: a holding is data.

## Where holdings are found

Oxide lists each holding as a feature of the deployment with project `position`, binding its base (`main`) and held (`position`) bridges, and the executor as a `multi_step` feature with its adapters. `@obsidion/core/oxide` parses them (`holdingFeatures`, `multiStepFeature`); the id's segment names the kind, `fea-vault-…` for yield and `fea-token-…` for spot, and a malformed feature is left out without failing the others. The config profile's `holdings` names which features show, in what order, with their display text; `held` and `portal` must match what the feature binds. `holdingCatalog` (`engine/holdings.ts`) joins the two. A holding the account holds but the profile does not list shows as exit-only.

## Stores

- **`holdings`** (`createHoldings`): the session's holdings, one store per kind, each derived from the catalog and the balances. A holding holds a balance when the account's L2 token for it is above zero.
- **`moves`** (`createMoveStore`): one persistent record per move under `acct/moves`, indexed by holding and by open or settled. Every change goes through `moveTransition`. The record's shape is the engine's, not the sdk's: of a quote it keeps what the route kept, the relayer tip, and each step's expected output and floor, and of a terms read the two limits. The store is at version 2; version 1, which held the sdk's quote whole, never shipped, and its records are dropped.

`selectMoveState` (`engine/moveState.ts`) derives what a move shows from its record and its burn's withdrawal record: proving, submitting, pending, delayed (the vault is illiquid or full, or the relayer dropped the release), done or failed. A delayed move is never failed.

## The transition

`moveTransition(record, event, now)` is the one place a move record changes. Its phases run `burning → burned → released → depositSeen → claimed`, with `failed` and `migrated` as the other terminal phases:

- `built` creates the record when this device builds the move; `replayed` creates one rebuilt from chain.
- `burned`: the burn is mined. `released`: the release ran the route. `depositSeen`: the route's portal deposit is on L1, with its inbox index, amount and message key. `claimed`: the deposit is claimed into the destination bridge.
- `observed` stores the terms' limits read while the release waits; the state selector reads them, never a stored conclusion.
- `migrated` creates the record of a retired version's move the upgrade imports. A settled one keeps its phase; any other is `migrated`, its funds moved by the upgrade.
- Only a move not yet released can fail. After the release its funds sit in the destination portal, and only their claim remains.

`runMove` (`moveFlows.ts`) seeds the move with its burn's withdrawal record and writes both in one `db.write`, before the node takes the burn. A burn that never went out, because the node refused it for notes an earlier burn spends, drops the seed and the move in one write. Each move's nonce derives the deposit's claim secret and the route's recovery salt from the master secret.

## Tasks

The moves run as runtime tasks:

- **`movesSettle`**, every 10 s: carries each open move through every phase the chain allows. It reads the burn's withdrawal record, or for a replayed move asks the source portal whether its withdrawal is spent, searches the destination portal for the deposit by its recipient commitment, and claims it. The search reads the L1 head once per pass and covers one `MOVE_SCAN_SPAN` of blocks per move per pass, from the record's `scanFrom` block or where the last pass stopped (`scannedTo`, kept `MOVE_SCAN_MARGIN` blocks behind the head so a reorg or a lagging replica cannot hide a deposit), so a pass costs each open move one bounded `getLogs`. The claim is the token's `store_deposit` utility simulation, as for a SIPA deposit: no transaction and no proof; the balance counts the stored deposit and a later spend consumes the L1→L2 message.
- **`movesReplay`**, once per session after the first balance: rebuilds the moves this device has no record of (`replayMoves`). Each burn's recovery events carry the move's nonce in its memo and its withdrawal id, and its route ends in a `portalDeposit` into the destination portal, so a fresh device finds every past move from the master secret and chain data. A burn the source portal has not released is written `burned` and waits like any other; a released one is written `released`, or `depositSeen` when its first bounded search finds the deposit. It marks the `movesReplayed` milestone.
- **`holdingsFigures`**, every minute: reads each holding's figure (share or token price, and a yield holding's rate) for the Savings and Invest values, a few holdings at a time, against the L1 head read once per pass. A token's symbol and decimals, a holding's route and whether it wraps the native token are read once per session.

## What the relayer prices

A move's relayer tip is paid in the token the burn withdraws: the base's token moving in, the held token moving out. The wallet prices a yield holding's token by its vault rate and a spot holding's by its USD feed (`heldTipPrice` in the sdk's `moveQuote.ts`). Oxide's relayer at the vendor pin prices every payout token at one USD per whole token, or at the vault rate of a USD asset (`UsdPeggedPriceOracle`), and relays only what it finds profitable. A spot holding's move out or send is therefore relayed only by a relayer run with `--allow-unprofitable`, as the sandbox's is, until oxide's feed-priced oracle lands and the token is among the relayer's accepted payout tokens. Do not list a spot holding in a production profile before then.

A yield holding on a spot base is parsed and claimed, but a move into it still prices its tip, shows its source balance and words its amount as Main's dollars; the sheet, the rows and the move-in tip take the base's feed before such a holding is listed.
