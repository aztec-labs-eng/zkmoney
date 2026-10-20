---
title: SIPA chain pipeline
---

# SIPA chain pipeline

Status: `proposal`. Phase 1 is implemented: `observeSipas` (front-core `oxide/sipaObservation.ts`) over the sdk readers in `services/sipaChain.ts`, read by `syncSipaDeposits`. Phases 2 to 4 are planned and not implemented.

This document specifies how the wallet reads the L1 state of every SIPA it tracks: one observation per tick over every SIPA and flavor, made of a fixed number of requests, whatever the number of SIPAs. [`sipa-deposits.md`](sipa-deposits.md) remains the reference for the deposit flow, its phases and its trust boundaries. This document replaces only how the rail learns what happened on L1.

## Why

The wallet grew one reader per flavor and per symptom. The deposit rail, the registration tick, the metadata migration observer, the historic probe and four UI pollers each scan their own SIPAs with their own windows. Inside the rail, each SIPA keeps its own cursor, lane, retry blocks and fallbacks. Three properties of that design cost the most:

- **Address-list filters.** `Sweep` and `Recovered` have no indexed field that names the SIPA, so the rail filters `getLogs` by an address list. Public RPCs cap that list: publicnode allows 10 addresses. With more than 10 due SIPAs, every batched read is refused, and the rail falls back to a full-range scan per SIPA, one after another.
- **Union windows.** A batched read spans the earliest start of every due SIPA, so one SIPA that scans from the deployment start drags every other SIPA's read back with it.
- **Per-flavor exceptions.** Telling a registration from an upgrade costs a `getCode` and a full-history `Sweep` scan per event. Claim inputs come from a receipt per sweep. A SIPA that is not due waits for a slow lane.

## On-chain facts this relies on

Verified against the vendored Oxide contracts at the current pin.

- Every flavor sweeps through `SIPABase._route`. The relayer fee, the fee recipient's cut and the portal's `transferFrom` are ERC-20 `Transfer` events with the SIPA as the indexed `from`. On mainnet, the swap leg of a USDC or USDT funding is a `Transfer` from the SIPA too. `recoverERC20` ends in a `Transfer` from the SIPA to the target.
- `OxidePortal.deposit` emits `Deposit(bytes32 indexed recipientCommitment, uint256 amount, bytes32 key, uint256 index)`. The commitment is the record's `recipientHash` unchanged: `computeStealthRecipientHash(salt, recipient)` for a deposit, and the derivation's `recipientCommitment` for a registration. It depends on the salt and the recipient only, not on the flavor, fee, implementation or address. `amount` is the credited amount that `Sweep` reports, and `index` and `key` are the claim inputs, so no receipt is read.
- Funding is an ERC-20 `Transfer` with the SIPA as the indexed `to`.
- `recoverETH` emits no `Transfer`. Its only trace is `Recovered(address(0), …)` and the ETH balance dropping to zero.
- No contract emits a deploy event. `SIPAFactory.isBlessed(sipa)` is true only for a deployed, genuine clone.
- Nothing on chain expires. The relayer drops a broadcast sweep that has waited 14 days (`DEFAULT_L1_OPERATIONS_MAX_PENDING_AGE_SECONDS`), and the resolver service deletes resolutions still unfunded after one day (`EXPIRATION_TIME_DAYS`). Neither moves funds, but after either, nothing sweeps the address unless the wallet acts. Every address must be watched for as long as it can hold funds.

## Design

### Subjects

A subject is one SIPA address the wallet tracks, with the commitment its sweeps deposit to and the tokens it can be funded with. Every flavor is a subject: resolver deposits, self-resolved deposits, registration addresses, metadata-update addresses and resolver payments. Sources add subjects to `SIPADepositStore`. They never read L1 themselves.

Several addresses can share one commitment: a registration and the upgrade that may stand behind its event share a salt. A sweep is attributed to an address by the outflow `Transfer` in the same transaction, so the observation never needs to know a flavor up front.

### One observation per tick

Each tick reads, at one head and concurrently:

| Read | Filter | Gives |
| --- | --- | --- |
| Portal deposits | `address = portal`, `topic0 = Deposit`, `topic1 ∈ commitments` | Every sweep of every subject: inbox index, credited amount, message key, block, transaction. |
| Outflows | `address ∈ funding tokens`, `topic0 = Transfer`, `topic1 ∈ subjects` | Which address each sweep came from, what it took, and every recovery. |
| Inflows | `address ∈ funding tokens`, `topic0 = Transfer`, `topic2 ∈ unattributed subjects` | Funder, funding transaction and funding block. Skipped when every subject is attributed. |
| Holdings | One Multicall3 `aggregate3` | Each subject's balance of each funding token, and its ETH. |

Every `getLogs` filters by indexed topics, which public RPCs accept by the hundred. The address lists hold at most the funding tokens (three on mainnet). Topic lists are split into chunks of `SIPA_TOPICS_PER_FILTER`.

A tick costs three `getLogs` and one `eth_call`, plus one `getBlock` per new block that dates a record. Message readiness and the claim itself stay L2 work.

### One cursor, two windows

The pipeline keeps one cursor per deployment (`observedThrough`), not one per SIPA.

- **Steady window:** `[observedThrough − SCAN_REORG_OVERLAP_BLOCKS, head]`, for every subject. At a 12 s tick it is a handful of blocks.
- **Backfill window:** `[deployment start, observedThrough]`, only for subjects added since the last tick, read once. A new subject is one with no `observedFrom` stamp. Every subject backfills from the deployment start: one filter covers every new subject, so a narrower start per subject saves nothing.

A tick advances the cursor only once its writes land. A sweep whose claim is not ready keeps its claim inputs on the record, so a later tick claims it without reading L1 again. Each window is read on its own: when one fails (a pruned history range, a refused request), its SIPAs keep their place (`rescanFrom`, or no `observedFrom` yet) and the others are observed and claimed.

### What each record becomes

The [per-SIPA phase machine](sipa-deposits.md#deposit-phase-machine) is unchanged. It now reads the observation instead of its own scans:

- A portal deposit attributed to the subject is a sweep. A sweep with a claimed inbox index is already settled; a sweep whose message is not ready is `pendingClaim`; otherwise the PXE claims it.
- A balance with no sweep in the window is funded, and is priced against the deposit floor as today: `sweeping` inside the sweep window, `recoverable` outside it.
- An outflow to anything but the portal, the relayer fee or the fee recipient, with no portal deposit in its transaction, is a recovery.
- An ETH balance that drops to zero with no outflow is an ETH recovery.

Lanes, per-SIPA cursors, retry blocks, `historyScanned`, the receipt read and the registration-or-upgrade probe are gone, and so are the per-SIPA fallbacks a refused batch used to take. A record carries `observedFrom` (its history was read), `rescanFrom` (a failed pass left it a window to re-read) and `pendingSweeps` (claim inputs of sweeps not yet claimed). `lastScannedBlock`, `unresolvedSweepBlocks`, `historyScanned` and `lastScanAt` are no longer in the record type; a stored record that still holds them parses as before and the pipeline ignores them. On the first pass after an upgrade, every record lacks `observedFrom` and reads its history once, in one observation for all of them: on an archive RPC (production's Alchemy) one request per read. A look-back taken because the history start could not be read stamps nothing, so the next pass tries the history again.

## How a pass works

```mermaid
flowchart TD
  subgraph sources [Where SIPAs come from]
    E["L2 SIPA events<br/>(fetchSipaEvents: resolver and self broadcasts)"]
    R["SIPADepositStore records<br/>(self-resolved addresses, registration seeds,<br/>resolver payments, every settled record)"]
  end
  E --> P
  R --> P
  P["plan: per event or record, derive the address and commitment<br/>offline; a non-deposit event also names its upgrade address"]
  P --> W{"window per SIPA"}
  W -->|no observedFrom| B["backfill: history start → head"]
  W -->|rescanFrom| X["rescan: its missed window → head"]
  W -->|otherwise| S["steady: cursor − 128 → head"]
  B --> O
  X --> O
  S --> O
  subgraph O [observeSipas: per window, all SIPAs at once]
    D["portal Deposit logs<br/>topic1 ∈ commitments"]
    F["token Transfer logs<br/>from ∈ SIPAs"]
    I["token Transfer logs<br/>to ∈ unattributed SIPAs"]
  end
  M["one Multicall3: balances + ETH"] --> A
  O --> A["attribute each deposit to the SIPA that sent tokens in its tx;<br/>outflows with no deposit are recoveries"]
  A --> Q["finish: resolve intent (upgrade swept? else registration),<br/>write discovery, then the phase machine per SIPA"]
  Q --> N["one batched nullifier lookup<br/>for every unclaimed sweep"]
  N -->|spent| WR
  N --> C{"sweep claimable?"}
  C -->|yes| K["PXE store_deposit claim, one at a time"]
  C -->|not yet| PS["pendingSweeps keeps the claim inputs"]
  Q -->|balance, no sweep| FL["sweeping / recoverable by the deposit floor"]
  K --> WR["record writes after one balance refresh"]
  PS --> WR
  FL --> WR
  WR --> CU["cursor = head, once every write landed"]
```

A failed window leaves its SIPAs `rescanFrom` (or unobserved) and the others proceed. Each `getLogs` window wider than 10k blocks is asked for whole first and read in 10k chunks only when the RPC refuses it.

## Benchmark

`pnpm --filter @obsidion/front-core bench:sipa` runs the real `syncSipaDeposits` for one account against a local JSON-RPC L1 and a fake L2 that both answer after `SIPA_BENCH_LATENCY_MS` (default 200 ms) per HTTP request or L2 call; same-tick JSON-RPC calls share one HTTP request, as against a real RPC. The account has 25 deposits funded, swept and claimed on another device over 375k blocks, one funded address awaiting its sweep and one below the floor. Two RPC profiles: archive (no limits, like production's Alchemy) and capped (10 addresses per filter, 10k-block ranges, like publicnode). "Previous storage" is the storage the previous pipeline itself wrote on its fresh-device run.

Measured 2026-10-20, previous pipeline at `7da9b5f59`:

| Scenario | Previous, archive | This, archive | Previous, capped | This, capped |
| --- | --- | --- | --- | --- |
| Fresh device (replays 25 spent deposits) | 9.5 s, 18 HTTP, 235 RPC, 77 L2 | 1.3 s, 4 HTTP, 60 RPC, 3 L2 | 66.2 s, 251 HTTP, 1,519 RPC, 77 L2 | 2.7 s, 11 HTTP, 211 RPC, 3 L2 |
| Steady pass | 1.0 s, 4 HTTP | 0.6 s, 3 HTTP | 1.0 s, 4 HTTP | 0.6 s, 3 HTTP |
| Slow-lane turn (previous: every 5 min) | 1.0 s, 4 HTTP | 0.6 s, 3 HTTP | 17.0 s, 83 HTTP | 0.6 s, 3 HTTP |
| First pass on previous storage | — | 0.6 s, 3 HTTP | — | 2.0 s, 10 HTTP |

On previous storage nothing is claimed twice: every recorded sweep is ledgered, and the history read is one request per log query on the archive profile. A fresh device checks every unclaimed sweep's nullifier before any claim, in batched `findLeavesIndexes` lookups (100 per request, all requests at once). A sweep whose deposit was spent is recorded claimed with no readiness read and no PXE claim, so 25 replayed spent deposits cost one L2 request instead of 75. A deposit stored on another device but unspent has no nullifier yet, and is claimed into this PXE as before.

## RPC budget

`R` is the deployment's age in 10k-block chunks, `N` the subjects, `T` the funding tokens.

| Situation | Before | After |
| --- | --- | --- |
| Steady tick, N ≤ 10 | 1 + T + 2 `getLogs`, 1 multicall | 3 `getLogs`, 1 multicall |
| Steady tick, N > 10 on publicnode | Batched reads refused, then per SIPA: about N × (2 + T) `getLogs`, one after another | 3 `getLogs`, 1 multicall |
| Fresh device, N replayed | About 2 × R/8 round trips one after another, plus a receipt per sweep, and per SIPA when refused | 3R `getLogs` total, R/8 round trips, no receipts |
| Registration or upgrade event | `getCode` and an R-chunk `Sweep` scan each | Nothing extra |

## Measured against publicnode Sepolia

The staging profile's L1 RPC, measured on 2026-10-20:

- `eth_getLogs` accepts at most 10 addresses per filter ("A maximum of 10 addresses is allowed"), and topic lists of 1,000 values.
- Ranges over 10k blocks are refused.
- History is pruned unevenly across the pool: a 100-block query 9k blocks back answered, 12k to 50k back failed with "pruned history unavailable", 100k back answered, and 500k back failed. A history backfill on this RPC fails until it reaches a backend that kept the range. The old pipeline had the same dependency.
- A steady window for 600 SIPAs took 7 JSON-RPC calls and 289 ms: two chunks each for deposits, outflows and inflows, and one multicall.

## Stranded funds

Each row is a way funds can sit with nothing acting on them. "Phase" says which phase closes it, or that it needs a product call.

| Gap | Today | Closed by |
| --- | --- | --- |
| Batched reads refused on a capped RPC, so sweeps are found late, one SIPA at a time | Slow, not lost | Phase 1 |
| A swept registration address that a new device never seeded | Unclaimed | Partly. Phase 1 finds a sweep to a tracked commitment from a tracked address, whatever its fee. A deposit to a tracked commitment from an untracked address is logged and dropped: seeding the address (PR #2713) is what makes it claimable |
| A reorg demotes a claimed record to `pendingClaim` | A re-included sweep older than the reorg overlap stays pending | Open: `demote` should set `rescanFrom` to the reorged block |
| A claimed record whose event never arrived is skipped once settled, so a second payment there goes unwatched | Unwatched | Phase 1: every subject is in every steady window |
| A resolver deposit funded after the resolver pruned its resolution (one day) never gets an event, and `ResolverPaymentWatcher` only looks at today and yesterday | No record, no exit | Open. The salt is an ECDH secret the wallet can derive, so a search over past days is possible. Needs a decision on how far back and how often |
| A funded, sweepable address the relayer dropped after 14 days | Funds sit, no broadcast | Open. Phase 2 re-publishes a broadcast for a record that stays `sweeping` past a threshold |
| A `recoverable` record waits for the user, and notifications stay quiet | Waits | Open, needs a product call |
| ETH at a legacy-eoa SIPA | "Contact support" | Open: the legacy contract source is not in the pin |
| Retired generations: the rail follows the live portal only, and the historic probe counts residuals without acting | Counted, not acted on | Phase 4 |
| An address typed into the stranded-recovery screen with no record | No path | Open |
| An L1 RPC that does not serve the deployment's whole log history (publicnode prunes unevenly) | A new device's backfill fails until it reaches a backend with the range | Open: the profiles need an RPC that serves the history, or the backfill needs its own source |

## Phases

1. **The observation and the rail.** The sdk readers (portal deposits by commitment, token flows by topic, holdings), the per-deployment cursor, and `syncSipaDeposits` reading the observation. Implemented.
2. **Registration on the rail.** The registration tick reads its address's record instead of scanning, and a `sweeping` record that stays unswept past a threshold re-publishes its broadcast.
3. **One balance source for the UI.** `useDepositWatch`, the deposit screen and the receive code read the rail's observation and wake the pass.
4. **Migration and retired generations.** The metadata observer and the historic probe add their SIPAs as subjects of their deployment's observation.
