---
title: SIPA chain pipeline
---

# SIPA chain pipeline

Status: implemented. `observeSipas` (front-core `oxide/sipaObservation.ts`) over the sdk readers in `services/sipaChain.ts` is read by `scanSipaDeposits` (`oxide/sipaScan.ts`), the registration tick, the screens, the migration and the retired-portal scans. Phase 4's action-time reads were not done.

This document specifies how the wallet reads the L1 state of every SIPA it tracks: one observation per tick over every SIPA and flavor, made of a fixed number of requests, whatever the number of SIPAs or forwarding-table rows. [`sipa-deposits.md`](sipa-deposits.md) remains the reference for the deposit flow, its phases and its trust boundaries. This document replaces only how the rail learns what happened on L1.

## Why

The wallet grew one reader per flavor and per symptom. The deposit rail, the registration tick, the metadata migration observer, the historic probe and four UI pollers each scanned their own SIPAs with their own windows; after phase 3 only the migration observer and the historic probe still do. Inside the rail, each SIPA keeps its own cursor, lane, retry blocks and fallbacks. Three properties of that design cost the most:

- **Address-keyed reads.** `Sweep` names no recipient, so the rail read each SIPA's sweeps by address, then each sweep's receipt for its message key, and fell back to a full-range scan per SIPA, one after another, whenever a batched read failed.
- **Union windows.** A batched read spans the earliest start of every due SIPA, so one SIPA that scans from the deployment start drags every other SIPA's read back with it.
- **Per-flavor exceptions.** Telling a registration from an upgrade costs a `getCode` and a full-history `Sweep` scan per event. Claim inputs come from a receipt per sweep. A SIPA that is not due waits for a slow lane.

## On-chain facts this relies on

Verified against the vendored Oxide contracts at the current pin.

- Every flavor sweeps through `SIPABase._route`. The relayer's tip, the fee recipient's cut, the beneficiary fee and the portal's `transferFrom` are ERC-20 `Transfer` events with the SIPA as the indexed `from`. On mainnet, the swap leg of a USDC or USDT funding is a `Transfer` from the SIPA too. `recoverERC20` ends in a `Transfer` from the SIPA to the target.
- `OxidePortal.deposit` emits `Deposit(bytes32 indexed recipientCommitment, uint256 amount, bytes32 key, uint256 index)`. The commitment is the record's `recipientHash` unchanged: `computeStealthRecipientHash(salt, recipient)` for a deposit, and the derivation's `recipientCommitment` for a registration. It depends on the salt and the recipient only, not on the flavor, fee, implementation or address. `amount` is the credited amount that `Sweep` reports, and `index` and `key` are the claim inputs, so no receipt is read.
- Funding is an ERC-20 `Transfer` with the SIPA as the indexed `to`.
- `recoverETH` emits no `Transfer`. Its only trace is `Recovered(address(0), …)` and the ETH balance dropping to zero.
- No contract emits a deploy event. `SIPAFactory.isBlessed(sipa)` is true only for a deployed, genuine clone.
- Nothing on chain expires. The relayer drops a broadcast sweep that has waited 14 days (`DEFAULT_L1_OPERATIONS_MAX_PENDING_AGE_SECONDS`), and the resolver service deletes resolutions still unfunded after one day (`EXPIRATION_TIME_DAYS`). Neither moves funds, but after either, nothing sweeps the address unless the wallet acts. Every address must be watched for as long as it can hold funds.

## Design

### Subjects

A subject is one SIPA address the wallet tracks, with the commitment its sweeps deposit to and the tokens it can be funded with. Every flavor is a subject: resolver deposits, self-resolved deposits, registration addresses, add-passkey addresses and resolver payments. Sources add subjects to the session's deposit store (`session.sipaDeposits`, `engine/deposits/sipaDeposits.ts`). They never read L1 themselves. A record changes only through `sipaDepositTransition`, one event per write; the store keeps one key per record under `acct/sipaDeposits` and indexes records by recipient.

Several addresses can share one commitment: a registration and the user operation that may stand behind its event share a salt. A sweep is attributed to an address by the outflow `Transfer` in the same transaction, so the observation never needs to know a flavor up front.

A deployment can replace its SIPA contracts (factory, implementations, table, subsidies) in place. The manifest entry's `revisions` lists the values each publish replaced, so `sipaGenerations` (core `oxide/sipaGenerations.ts`) rebuilds every earlier set. An event that no record shows funded also adds its address under each earlier set as a subject, until that address has a record of its own. An address the chain shows in use gets a record with its set's origin, so it is priced on its own table and published through its own factory and subsidy. Only events derive these addresses, so a set the cursors were not read with is backfilled from the history start by the next discovery pass; a pass without events neither spends nor records that backfill. Every pass adopts a stray. Its origin comes from the clone: the vouching factory, the implementation that factory reports, and the clone's own intent hash, table and recovery commitment. The origin is kept only when the recovery commitment is this wallet's. A pass that backfills every SIPA leaves a record whose plan failed its whole history to re-read, so one failing plan does not repeat the backfill.

### One observation per tick

Each tick reads, at one head and concurrently:

| Read | Filter | Gives |
| --- | --- | --- |
| Portal deposits | `address ∈ row portals`, `topic0 = Deposit`, `topic1 ∈ commitments` | Every sweep of every subject: inbox index, credited amount, message key, block, transaction, and the portal, which names the row the sweep settled on. |
| Outflows | `address ∈ funding tokens`, `topic0 = Transfer`, `topic1 ∈ subjects` | Which address each sweep came from, what it took, and every recovery. |
| Inflows | `address ∈ funding tokens`, `topic0 = Transfer`, `topic2 ∈ unattributed subjects` | Funder, funding transaction and funding block. Skipped when every subject is attributed. |
| Holdings | One Multicall3 `aggregate3` | Each subject's balance of each funding token, and its ETH. |

SIPAs go in indexed topic lists, split into chunks of `SIPA_TOPICS_PER_FILTER`; the address lists hold the row portals and the funding tokens of every row. A row adds addresses to a filter, never a request.

A tick costs three `getLogs` and one `eth_call`, plus one `getBlock` per new block that dates a record. Message readiness and the claim itself stay L2 work.

### One cursor, two windows

The pipeline keeps one cursor per deployment, not one per SIPA. It is stored per row portal and recipient (`acct/sipaCursor/<portal>/<recipient>`), and a pass reads through the earliest of them; every pass moves them together.

- **Steady window:** `[cursor − SCAN_REORG_OVERLAP_BLOCKS, head]`, for every subject. At a 12 s tick it is a handful of blocks.
- **Backfill window:** `[deployment start, cursor]`, only for subjects added since the last tick, read once. A new subject is one with no `observedFrom` stamp. Every subject backfills from the deployment start: one filter covers every new subject, so a narrower start per subject saves nothing.

A row portal with no cursor, such as a row the table added, has unread history on every subject, so the pass backfills every subject, as on the first pass after an upgrade. The portal gets its cursor only once that backfill read the whole history; after a look-back it stays without one and the next pass backfills again. A scan reads the recipient's records once and works on its own copy of them; it commits every event it made and the cursor in one transaction at its end, so the cursor never lands without the records it covers. A sweep it sees keeps its claim inputs on the record (`pendingSweeps`), so the claim run claims it without reading L1. A claim that lands in the PXE saves `claimLanded` at once, before the run's balance read, and `claimed` once that read lands. Each window is read on its own: when one fails, its SIPAs keep their place (`rescanFrom`, or no `observedFrom` yet) and the others are observed and claimed.

### What each record becomes

The [per-SIPA phase machine](sipa-deposits.md#deposit-phase-machine) is unchanged. It now reads the observation instead of its own scans:

- A portal deposit attributed to the subject is a sweep. A sweep with a claimed inbox index is already settled; a sweep whose message is not ready is `pendingClaim`; otherwise the PXE claims it.
- A balance with no sweep in the window is funded, and is priced against the deposit floor as today: `sweeping` inside the sweep window, `recoverable` outside it.
- An outflow to anything but the portal, the relayer fee or the fee recipient, with no portal deposit in its transaction, is a recovery.
- An ETH balance that drops to zero with no outflow is an ETH recovery.

Lanes, per-SIPA cursors, retry blocks, `historyScanned`, the receipt read and the registration-or-upgrade probe are gone, and so are the per-SIPA fallbacks a refused batch used to take. A record carries `observedFrom` (its history was read), `rescanFrom` (a failed pass left it a window to re-read) and `pendingSweeps` (claim inputs of sweeps not yet claimed). The store's first open carries every record of the legacy `@obsidion/sipa-deposits/records` blob forward, strips `lastScannedBlock`, `unresolvedSweepBlocks`, `historyScanned` and `lastScanAt`, and turns a saved `error` into `failure`; the legacy cursors are not carried, so the first pass reads every history once, in one observation for all of them: one request per read on production's RPC. A look-back taken because the history start could not be read stamps nothing, so the next pass tries the history again.

### Broadcasts on the record

An address this wallet publishes carries its broadcast on its record (`broadcast`): the kind (registration, deposit or pool), the source the executor rebuilds it from, the state (`queued`, `proving`, `sent` or `landed`), the failure count, the retry time, the hash, the operation the attempts report through, and `wait` when it waits for an unlock, a registration or a balance move. The hand-out and the rotation flow owe a broadcast (`oweBroadcast`). A registration owes its broadcast in the write that confirms its tag (`registrations.start` when the route confirms it, `registrations.confirmTag` otherwise), through `deposits.apply` in the same transaction; an address with no record yet gets one that holds only its broadcast until a creation event fills it in. The `sipaBroadcasts` session task runs them one at a time, registrations first, then funded addresses, the user's own and the pool. It asks the chain before every attempt, saves the hash before the node takes the tx, retries a failure after a backoff of 30 s to 5 min without end, and decides a sent hash from its receipt every 5 s. A page that sends an address's tx itself holds the address, so the task leaves it until the send settles. A landed broadcast changes only when the address is paid again and is published once more. The store's version 2 folds the account's jobs from the legacy `@obsidion/sipa-broadcasts` blob into their records; a saved wait text becomes `wait`, and any other failure text becomes `failure`.

## How a pass works

```mermaid
flowchart TD
  subgraph sources [Where SIPAs come from]
    E["L2 SIPA events on every row's L2 token<br/>(fetchSipaEvents: resolver and self broadcasts)"]
    R["session deposit records<br/>(self-resolved addresses, registration seeds,<br/>resolver payments, every settled record)"]
  end
  E --> P
  R --> P
  P["plan: per event or record, derive the address and commitment<br/>offline; a non-deposit event also names its add-passkey candidates"]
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
  A --> Q["finish: resolve intent (add-passkey swept? else registration),<br/>write discovery, then the phase machine per SIPA"]
  Q -->|sweep| PS["pendingClaim: pendingSweeps keeps the claim inputs"]
  PS --> N["one batched nullifier lookup per row L2 token:<br/>a spent deposit's sweep is marked spent"]
  Q -->|balance, no sweep| FL["sweeping / recoverable by the deposit floor"]
  N --> WR["one write: every record event and cursor = head"]
  FL --> WR
  WR -->|wakes| S0
  subgraph CL [sipaClaim: the store and L2 only]
    S0{"sweep spent?"}
    S0 -->|yes| CD["claimed in one write"]
    S0 -->|no| C{"message ready?"}
    C -->|yes| K["PXE store_deposit claim, one at a time;<br/>claimLanded, then one balance refresh"]
    C -->|not yet| KP["stays pendingClaim for a later run"]
    K --> CD
  end
```

Three session tasks run the pipeline (`wallet-features/src/flows/deposit/sipaTasks.ts`), and each runs one kind of pass. The runtime paces them all: a run returns the delay to its next run, a failed run backs off, and while the page is hidden each waits at least 12 s between runs.

| Task | Runs while | Pass | Cadence |
|---|---|---|---|
| `sipaCheck` | a screen watches an address (`sipaPipeline.watch`), or signup holds a registration's funds | L1 alone (`discover: false`) | 4 s while watched, 12 s in custody; at once when a watch starts, or when the backoff ends, which is at most 30 s |
| `sipaScan` | the first balance is in, or the boot wait for it ran out | full: L2 `SIPA` events, direct migration deposits, resolver candidates while shown, and L1 | 12 s while anything is in flight, 60 s once nothing is; at once when a pass finds a funded resolver address, or a `sipaCheck` read finds new funds or a new sweep |
| `sipaClaim` | the first balance is in, or the boot wait for it ran out | the store and L2 only | 12 s, and when a full pass wakes it; a run that leaves a sweep unclaimed, or whose pass runs past 300 s, fails and backs off from 12 s to at most 300 s |

`sipaCheck` and `sipaScan` are the only writers of what L1 says and of the cursor. A full pass wakes `sipaClaim`. A clean full pass followed by a clean claim run marks `depositsReplayed`. The tasks' passes go through one queue, so two passes never write the same records together.

A failed window leaves its SIPAs `rescanFrom` (or unobserved) and the others proceed. Each `getLogs` window wider than 10k blocks is asked for whole first and read in 10k chunks only when the RPC refuses it.

## Benchmark

`pnpm --filter @obsidion/front-core bench:sipa` runs the real scan and then the claim run for one account against a local JSON-RPC L1 and a fake L2 that both answer after `SIPA_BENCH_LATENCY_MS` (default 200 ms) per HTTP request or L2 call; same-tick JSON-RPC calls share one HTTP request, as against a real RPC. The L1 answers like production's archive RPC: no limit on filter lists or ranges. The account has 25 deposits funded, swept and spent on another device over 375k blocks, one funded address awaiting its sweep and one below the floor. "Previous storage" is the storage the previous pipeline itself wrote on its fresh-device run.

Measured 2026-10-20, previous pipeline at `7da9b5f59`:

| Scenario | Previous | This |
| --- | --- | --- |
| Fresh device (replays 25 spent deposits) | 9.5 s, 18 HTTP, 235 RPC, 77 L2 | 1.3 s, 4 HTTP, 60 RPC, 3 L2 |
| Steady pass | 1.0 s, 4 HTTP | 0.6 s, 3 HTTP |
| Slow-lane turn (previous: every 5 min) | 1.0 s, 4 HTTP | 0.6 s, 3 HTTP |
| First pass on previous storage | — | 0.6 s, 3 HTTP |
| Watched tick, no new block (observe-only) | — | 0.2 s, 1 HTTP, 1 RPC |

On previous storage nothing is claimed twice: every recorded sweep is ledgered, and the history read is one request per log query. The scan checks every pending sweep's nullifier before it writes the sweep, in batched `findLeavesIndexes` lookups (100 per request, all requests at once), so a spent deposit never reads as arriving funds. The claim run records a spent sweep claimed with no readiness read and no PXE claim, so 25 replayed spent deposits cost one L2 request instead of 75. A deposit stored on another device but unspent has no nullifier yet, and is claimed into this PXE as before.

The token contract keys a deposit's nullifier with the recipient's nullifier hiding key as its PXE holds it. An Obsidion account's PXE keys come from its account secret (`deriveAccountSecretKey(msk)`), not from the MSK, so the rail takes the key from the account (`sipaNullifierHidingKey`, over `makeDepositSpendMetadataResolver`). A key derived from the MSK matches no nullifier, and every spent deposit then costs a PXE claim that fails with "deposit already spent". The bench's fake node reads every nullifier as spent, whatever the key, so it measures requests. The pipeline suites answer the lookup per message hash (`readConsumed`), so they check neither the nullifier nor the key. `packages/sdk/test/services/sipa/sipaDepositsConsumed.sandbox.test.ts` checks `sipaNullifierHidingKey` against the token contract.

## RPC budget

`R` is the deployment's age in 10k-block chunks, `T` the funding tokens.

| Situation | Before | After |
| --- | --- | --- |
| Steady tick | 1 + T + 2 `getLogs`, 1 multicall, and a full rescan of every settled SIPA every 5 minutes | 3 `getLogs`, 1 multicall |
| Fresh device, N replayed | Two rounds of R-chunk scans one after another, a receipt per sweep, and a PXE claim attempt per sweep | 3 `getLogs` (one request each), no receipts, one batched nullifier lookup per row L2 token |
| Registration or upgrade event | `getCode` and an R-chunk `Sweep` scan each | Nothing extra |
| A row added to the table | — | One backfill of every subject: 3 `getLogs` (one request each) |
| A screen watching an address | 1 balance read per screen every 5–10 s, beside the rail's own tick | 1 `eth_blockNumber` per 4 s; a steady-tick observation once per block |

## Stranded funds

Each row is a way funds can sit with nothing acting on them. "Phase" says which phase closes it, or that it needs a product call.

| Gap | Today | Closed by |
| --- | --- | --- |
| A swept SIPA this device never derived, such as a name's registration at another fee: its deposit goes to a tracked commitment from an untracked address | Unclaimed | Phase 1b: a deposit is attributed only to the SIPA that sent tokens in its transaction, and a stray one's own `Sweep` log names its SIPA, which is tracked and claimed on the next pass |
| An L1 reorg removes a sweep after its claim | The record stays `claimed` | Open. The SIPA claim is a local `store_deposit` simulation with no claim transaction, so nothing reads it back from a receipt; an L1 sweep reorg after a claim has no handling |
| A claimed record whose event never arrived is skipped once settled, so a second payment there goes unwatched | Unwatched | Phase 1: every subject is in every steady window |
| A resolver deposit: the resolver hands out the address but does not publish it, so the relayer never learns of it and no event arrives | No record, no exit, beyond the resolver window | The salt is an ECDH secret the wallet derives. While the page is shown, each full pass reads the addresses of the last 24 chain days (`RESOLVER_LOOKBACK_DAYS`), each day up to 15 nonces past the highest recorded one (about three resolutions) and never more than 60, in the pass's one Multicall3. A funded one is recorded and owes a funded deposit broadcast in the same write, so it is published before any pool fill. An ETH-only one owes none. A payment older than 24 days has no record |
| A self-derived address shown on a lost device before its broadcast landed: from the next chain day no device derives its slot again | No record, no sweep | Each full pass also reads the account's own slots on the pinned deployment over the last 24 chain days, each day from its floor in the pass's own `SIPA` event salts up to 3 slots past it (`SELF_SLOTS`), in the same Multicall3. A funded one is recorded with its `slot` and owes a funded deposit broadcast. A new address is refused while 3 own slots of those days are unpublished, so every shown slot stays inside the window. Settings recovery finds an older one: when a pasted address has no record, it searches the account's slots offline from the deployment's `deployedAt` day, past each day's recorded and published slots, and records a match the same way |
| A funded, sweepable address the relayer dropped after 14 days | Funds sit, no broadcast | Phase 1b: a record `sweeping` for `SWEEP_OVERDUE_MS` (1 hour) owes its broadcast again, at most once per `REPUBLISH_INTERVAL_MS` (a day), in the pass's own write. The record's own broadcast is repeated; with none, a resweepable address owes one its deposit record rebuilds, so a device that never published the address, a resolver-published address and a previous account's address are covered. The broadcast executor drops one whose record no longer deploys to the address. A registration's or a rotation's address is repeated only by the device that holds its signed inputs |
| A claimed address paid again, on a device with no broadcast for it (a new browser, cleared storage) | Funds sit, no broadcast; only the manual exits | The same republish: the pass that sees the new funds owes a broadcast the record rebuilds, which lands only once mined after the payment was seen and counts as that day's overdue ask |
| A `recoverable` record waits for the user, and notifications stay quiet | Waits | Open, needs a product call |
| ETH at a legacy-eoa SIPA | "Contact support" | Open: the legacy contract source is not in the pin |
| Retired generations: the rail follows the live portal only, and the historic probe counts residuals without acting | Counted, not acted on; a failed read can count as nothing | Phase 4 makes the count one observation per portal and marks a failed or stray read `incomplete`. Acting on residuals stays the upgrade dialog's |
| An address handed out before the deployment replaced its SIPA contracts in place | Found, priced, published and claimed under its own set | `revisions` names every earlier set: discovery reads an event's address under each one, strays are vouched by any set's factory and filed with their set's origin, and a broadcast deploys through the address's own factory and subsidy. A registration address of an earlier set cannot register: the current controller accepts only its own factory's clones, so it is recovered |
| An address typed into the stranded-recovery screen with no record | No path | Open |
| A backup passkey rotation's funded add-passkey address whose change can no longer run | Recover in the Passkeys panel; the attempt ends `recovered` | The rotation's record carries its `account` origin, so the Settings recovery deploys the clone and the account's passkey signs ([ZKM-1583](https://linear.app/aztec-labs/issue/ZKM-1583)). The activity row offers no exit on it |

An accepted limitation: if the PXE store is lost while the wallet database survives, the rail does not store claimed deposits again, so the balance under-counts until a full reset. A `stored_deposits` utility in Oxide is the fix.

## Phase 4: migration and retired deployments

### What still reads SIPAs on its own

| Reader | SIPAs | Reads | When |
| --- | --- | --- | --- |
| Metadata migration (`MetadataMigrationService.observe`) | None of its own: each batch is a direct deposit, which the deposit rail finds by its commitment and claims | The rail's record of what it claimed under each batch's commitment | Every 5 s while a migration runs, and from boot while one is `arriving` |
| Historic probe (`probeAccountResiduals` → `historicResiduals` → `scanRefundableDeposits`) | Every SIPA derived on each retired deployment | Per SIPA, one after another: `balanceOf`, `Sweep` logs over the deployment's life, a receipt per sweep, and an L2 nullifier read per sweep | Once per boot, and on "Try again"; nothing is kept, so every boot repeats it |
| Frozen source (`sourceSweptDeposits` → `scanSweptDeposits`) | The same retired SIPAs | The same `Sweep` logs and receipts | While a frozen-source migration plans and reconciles its batches |

The migration's destination SIPAs are already rail subjects: the rail discovers them from their `SIPA` events on the live token, observes them and claims them. The migration reads and claims the same sweeps again. Its two checks also disagree: `observe` decides on the last sweep alone, while `receiveMigrationSweeps` waits for every sweep.

### Live destinations: the migration reads the rail

As registration did in phase 2:

- **Discovery.** The rail already finds the migration's destination SIPAs from the `SIPA` events their broadcasts send this wallet, observes them and claims them.
- **What the migration reads.** The session hands the migration `received(sipa)` over the rail's store (`sipaSweepsReceived`): true once the record is `claimed`, with at least one claimed inbox index and nothing pending.
- **One rule for phase transitions.** Phase transitions follow that one rule, which replaces today's two diverging checks.
- **What it stops doing.** `observe()`, `subscribe()`, recovery and the batch arrival stop reading SIPAs from L1 and stop claiming. `receiveMigrationSweeps` goes.
- **What stays.** The reads that are not about SIPAs: metadata state, the Inbox registration message, the FPC subscription, and the receipts of the migration's own transactions.

The migration advances only while the rail runs, which it does on every wallet route, beside the migration's own mount. The sandbox settlement e2e runs a real rail pass in its `received`.

### Retired deployments: one observation per portal

A retired deployment has its own portal, token and L2, so it does not become a rail subject; the live rail never plans it. What carries over is the observation itself, since `observeSipas` already takes `{ portals, tokens, subjects, head }`:

- **Subjects.** The probe builds one subject per derived SIPA: its address, its commitment (which `deriveRefundableSipaSources` computes today and drops), and the deployment's start as `fromBlock`. It then runs one observation per retired portal, with `tokens = [tuple.token]`.
- **Cost per deployment.** That is 3 `getLogs` and 1 multicall, instead of N `getLogs`, N `balanceOf` and S receipts.
- **Batched claimed check.** On a live tuple, the claimed check becomes one batched `readSipaDepositsConsumed` instead of S sequential nullifier reads.
- **Never a silent zero.** A failed window or a stray deposit marks the deployment `incomplete`, never "nothing here". The frozen path keeps its hard failure on an unmatched sweep.
- **Frozen source.** It reuses the same observation, so a migration does not scan its source twice.
- **Verified event.** Every current-protocol staging portal (`0x20F1…`, `0x12E9…`, `0xe980…`) emits the same `Deposit(bytes32 indexed recipientCommitment, …)` topic, checked against their bytecode. The production manifest is access-controlled; the implementation must check its retired portals too before relying on the topic filter.

The probe keeps no state: every boot runs one observation per retired deployment again, 3 whole-range `getLogs` and 1 multicall. A cursor would save those few requests at the cost of a store scoped by portal. The session's deposit store cannot hold these records, because its pass plans every record with a salt and this recipient against the live portal. The resolver-operator history that names a retired deployment's senders is read once per session per registry; later scans read only the blocks past it (`fetchHistoricalSipaResolverOperators`).

### Action-time reads go through the rail

A refund, a recovery or a new address must not act on a record that is up to one tick stale. The registration recovery's `assertUnfunded`, `assertRefunded` and `reconcile` (front-core `registrationRefunds.ts`) run a scan for the address and read its record, instead of their own balance reads. Its `prepare` needs one token's raw balance, which the record does not hold, so it keeps its read, as do the recovery and manual-sweep paths (raw per-token balances, ETH, deployed code).

### Phase 4 deletions

- First PR, the migration on the rail: `receiveMigrationSweeps`, and the migration's `Sweep` scans, receipts, readiness reads and claims in `observe()`, `subscribe()`, recovery and batch arrival.
- Second PR, one observation per retired portal:
  - `readSweepEvents`, `readDepositMessageKey` and `isSipaDepositClaimed` (sdk `sipaClaim.ts`), whose last callers are the refund scans;
  - `createRefundDepositL1Reads`, and the already-uncalled `enumerateRefundableDeposits`;
  - `scanRefundableDeposits` and `scanSweptDeposits`, reduced to reading an observation.
- Third PR, action-time reads: the balance reads in `assertRegistrationUnfunded`, `assertRegistrationRefunded` and `reconcileRegistrationRefund`.

The registration funding detail (`useFundingTransfer`, the total funded shown after the sweep) keeps its one-off `readFundingTransfers` read. Moving it would make the rail read incoming transfers for good and add a record field. It would also bring its own edge cases:

- a sweep that moved several tokens;
- funds that left by recovery;
- more than one token unswept at once.

Phase 4 lands as three PRs: the migration on the rail, one observation per retired portal, and the action-time reads.

## Phases

1. **The observation and the rail.** The sdk readers (portal deposits by commitment, token flows by topic, holdings), the per-deployment cursor, and the scan reading the observation. Implemented.
1b. **The rail's gaps.** Stray deposits adopted, overdue sweeps published again. Implemented.
2. **Registration on the rail.** Implemented. The registration tick reads its address's record (`heldBalance`, the sweep ledger, `fundingTxHash`) instead of reading L1; only the schedule floor's immutables stay L1 reads. Signup (`/claim`) runs the rail as an observe-only pass while its registration holds custody: L1 reads and record writes, no events, readiness reads or claims, and no token, so the sponsored account setup beside it keeps the PXE. The full rail claims once the wallet routes mount.
3. **One balance source for the UI.** Implemented. `useDepositWatch`, the deposit sheet, the receive code and the registration detail read the address's record (`heldBalance`, a funded record, `sweepTxHash`) instead of reading L1. The `sipaCheck` task reads L1 alone every 4 s while a screen watches (`sipaPipeline.watch`) and every 12 s while signup holds custody. A pass whose head has not passed the cursor, with every SIPA already read through it, reads only the head, so watching costs one `eth_blockNumber` per tick and a full observation once per block. Signup keys off the pending registration record, so a signup reloaded before it saved the wallet identity still observes. Still reading L1 on their own: the registration funding detail (`useFundingTransfer`, the total funded across tokens, which the record does not keep), the refund and recovery actions' just-in-time balance reads, the resolver deployment reads, and the migration readers of phase 4.
4. **Migration and retired deployments.** Designed in [Phase 4](#phase-4-migration-and-retired-deployments): the migration reads the rail's records for its live destinations, and the historic probe and the frozen source read one observation per retired portal.
