# Decentralized sweep relayer — plan

Status: proposal · updated 2026-06-10 ·
Context: `sweep-pipeline-redesign.md` (leg-split groundwork) and
`../bridge/stealth-bridge.md` §7 (trust model).

Move the **L1 sweep** from one singleton relayer to **N independent relayer
instances** — each with its own L1 EOA, each detecting funded stealth deposits
and sweeping them — coordinating with **no shared queue and no leader**. The
chain is the only thing they agree through. Zero L1 contract changes.

## Status at a glance

**Built (this branch):**
- Leg split — `BridgeService.processDeposit` → `sweepStealthDeposit` /
  `resolveSweptDeposit` / `claimSweptDeposit` (behavior-preserving).
- Public `GET /pending-sweeps` feed on `ens-gateway` (public params only) +
  privacy regression test + single-flight TTL cache (`Cache-Control` for the edge).
- Standalone **sweeper**: **event-driven funding detection** (per-relayer
  `Transfer` subscription + reconcile-poll safety net), rendezvous assignment +
  steal-on-timeout, registry-sourced relayer set + L1 addresses (env fallback),
  signer-agnostic (KMS *xor* raw key), race + CREATE2 chain-dedup backstop.

**In progress (this plan, our team):**
- N-instance infra — terraform N relayer KMS keys + ECS tasks; CI/CD
  publication of `relayers[]` (§8).
- External-operator distribution — image + compose stack (§9).

**External — Oxide L2 team (in progress, not ours):**
- **Lazy / just-in-time self-claim** and the **L2 pending-claims machinery**.
  The sweep leaves the L1→L2 message unconsumed; the recipient's wallet claims
  it at spend. We depend on this but do not build it. See §1.

## 1. Scope

- **In scope:** decentralizing the **L1 sweep** — detection, assignment,
  execution across N instances; the membership registry; first-party and
  external operator deployment.
- **Not ours — the L2 claim.** The claim is moving to lazy/JIT self-claim by
  the recipient (Oxide, in progress): the sweep creates the L1→L2 message and
  leaves it unconsumed; new L2 contract machinery records a **pending claim**;
  the wallet consumes it just-in-time, bundled into a spend it already proves
  and pays for. **Relayers never write L2, never hold `(recipient,
  shared_secret)`, never pay L2 fees.** The relayer's sole job is the L1 sweep.
  - Until lazy claim ships, the **existing eager push-claim path stays as the
    baseline** (the gateway dispatches a sweep+claim job as today). Sweep
    decentralization is independent of it and ships first.
  - Two dependencies on Oxide's design that affect us: (1) the L2-side "record
    pending claim" step must **not** require the relayer to write L2; (2) a
    transition/fallback claimer is needed for in-flight and pre-upgrade
    deposits.

## 2. Why this is mostly an off-chain problem

Two facts carry the whole design:

1. **`StealthDepositFactory.deploy(...)` is permissionless**
   (`packages/l1-bridge/contracts/StealthDepositFactory.sol:39` — no access
   control). Any EOA with `(salt, recipientHash, refundAddress)` can sweep. No
   on-chain allowlist is needed and none should be added — permissionlessness
   *is* the decentralization primitive.

2. **The chain is already the dedup / consensus layer.**
   - Double-sweep: the second `deploy` reverts on the CREATE2 collision; the
     recovery path (`SweepManager.findHistoricalDepositEvent`) reconstructs the
     portal `Deposit` event from logs. (Event = oxide TEEPortal's
     `Deposit(bytes32 indexed recipientHash, uint256 amount, bytes32 key,
     uint256 index)`; `key` = message key, `index` = L1→L2 leaf index.)
   - Single-shot at the value layer: the `StealthDeposit` constructor sweeps the
     current balance once; redeploy at the same address is impossible.

So the coordination layer is designed to **minimize** duplicate sweeps, not
**prevent** them — prevention is the chain's job. Every failure mode degrades to
"someone wasted gas," never "funds wrong": the trust model
(`stealth-bridge.md §7.1`) binds amount + recipient + tag into `recipientHash`,
so a relayer cannot steal or redirect.

The sweep params are public-by-construction — `depositAddress`, `salt`
(`keccak(recipientHash, refundAddress, token)`), `recipientHash` (on-chain in
the L1→L2 message), `refundAddress` (constructor arg). None link a deposit to an
L2 recipient; the linkage `(shared_secret, recipient)` is only needed for the
claim, which isn't ours. **So distributing sweep params to N relayers has zero
privacy cost** — the reason the leg split is the precondition.

## 3. Architecture

```
                 ens-gateway  (minter; holds recipient, shared_secret)
                       │  publishes PUBLIC intents
                       │  GET /pending-sweeps
                       │  { depositAddr, salt, recipientHash, refundAddr }
       ┌───────────────┼────────────────┐
       ▼               ▼                ▼
  ┌─────────┐     ┌─────────┐      ┌─────────┐   each instance:
  │Relayer 1│     │Relayer 2│  ··· │Relayer N│   • own EOA  • event-driven detect
  │  EOA k1 │     │  EOA k2 │      │  EOA kN │   • rendezvous-rank the deposit
  └────┬────┘     └────┬────┘      └────┬────┘   • primary sweeps / backup steals
       └──────────  factory.deploy (own EOA)  ───┘
                       ▼
  ┌─────────────────────── L1 ──────────────────────┐
  │ StealthDepositDeployed  → peers see it, stop      │  ← "sweep done" bus
  │ Deposit(recipientHash, …) → L1→L2 message created │
  └───────────────────────────┬──────────────────────┘
                               ▼
            recipient wallet lazy-claims at spend
            (Oxide L2 pending-claims — NOT the relayer)
```

No relayer→relayer messaging, no shared work queue. The "sweep done" broadcast
is literally the on-chain `StealthDepositDeployed` event — every relayer
observes it to stop racing a deposit a peer already took.

## 4. Work assignment — rendezvous hashing + steal-on-timeout

Each relayer is identified by its **EOA address** (the membership comes from the
registry, §8). For a funded deposit `D`, every relayer independently computes the
same ranking, with no communication:

```
score(r, D) = keccak256(r.eoa ‖ D.depositAddress)
rank(D)     = members sorted by score, descending          // Highest-Random-Weight
```

- **rank 0 (primary):** sweep immediately on detecting funding.
- **rank k > 0 (backup):** wait `k · T_steal` (≈ 20–30s, above L1 inclusion
  latency); on expiry, if the chain shows no `StealthDepositDeployed(D)`, the
  primary is presumed dead → sweep (steal).

Properties:
- **Steady state:** exactly one sweep per deposit, no waste, no coordination.
- **Failover:** a dead primary costs one `T_steal`, then rank-1 takes over, etc.
- **Churn:** add/remove a relayer reshuffles only ~1/N of assignments; transient
  set disagreement is harmless (worst case two sweep, second reverts).
- **Anti-grief:** honest relayers only sweep their rank-0 shard; a griefer who
  sweeps others' deposits just bridges those funds at their own gas expense.

Implemented in `src/sweeper/rendezvous.ts` + `Sweeper.ts`. (Optional small jitter
on `k · T_steal` avoids a thundering herd under set disagreement.)

## 5. Detection — event-driven

A relayer needs two inputs: (a) which addresses are tracked deposits + their
public params, and (b) which are funded.

**(a) Intents — the gateway's public feed.** The gateway is the
address-derivation authority (holds `viewingKeyNodeXpriv`) and stays the minter.
`GET /pending-sweeps` projects each pending `stealth_addresses` row to **public
params only** — `{ resolver, depositAddress, salt, recipientHash, refundAddress,
signature }`, never `shared_secret` / `recipient` / `nonce` /
`ephemeralPublicKey`. Each relayer refreshes this into a local **watch set**.

**(b) Funding — event-driven.** Each relayer runs a `Transfer(_, to, _)`
subscription on the bridge token (`src/sweeper/fundingWatcher.ts`); a transfer
to an address in its watch set fires the §4 rendezvous decision immediately
(primary sweeps the instant funding lands). `L1_WS_URL` gives a low-latency
WebSocket sub; otherwise HTTP block-polling, which self-heals.

The periodic feed-refresh tick (`SWEEP_POLL_INTERVAL_MS`, default 5s) is the
**reconcile safety net**, not the primary path: it ingests newly-minted intents,
catches funding that arrived before an intent was ingested (the
mint-then-fund-before-refresh race), re-checks backups whose steal timer is due,
and covers any events missed during a disconnect. A per-deposit in-flight guard
keeps the event trigger and the reconcile tick from double-submitting on one EOA.

The gateway's own `TransferListener` *dispatch* path is retired once relayers
detect for themselves; the gateway stays minter + intent publisher.

**Feed must stay bounded (gateway dependency).** The watch set is `O(D)` where
D = *pending* deposits, rebuilt from the feed each tick and held in memory; the
sweeper prunes its `handled`/`firstSeenFunded` state to the live feed so it's
also `O(D)`. This all relies on the gateway dropping **swept** deposits from
`/pending-sweeps`. Today the existing dispatch flow marks them swept; once that's
retired, the gateway must instead **observe `StealthDepositDeployed`/`Deposit`
on-chain** to mark swept and keep the feed unswept-only. **That gateway-side
chain watcher is still owed** — without it the feed (and every relayer's watch
set) grows unbounded.

The N-poller load on the feed itself is **bounded by caching** *[done]*: an
in-process single-flight TTL cache collapses concurrent/repeated polls to one
`getPendingAddresses` query per window (no origin stampede on expiry), and
`Cache-Control: public` lets CloudFront serve the other N−1 at the edge — so the
origin does ~1 genuine response per TTL regardless of N. No iac change: the
existing `ens-gateway` distribution (`modules/cloudfront-origin`) already caches
GET with `header_behavior = "none"`, so the cache key is the path only (the auth
header is forwarded but excluded from the key) — all relayers share one entry.
The response is global + slow-changing + staleness-tolerant, so this is safe. A
slower reconcile and/or an incremental/cursored feed are further levers if needed.

## 6. Scaling

Let **N** = relayers, **D** = pending (tracked-but-unswept) deposits, **T** =
bridge-token `Transfer` rate (event-driven path).

**Rankings are never stored** — a rank is a pure function of
`(depositAddress, relayerSet)`, computed on demand (O(N) keccak), used, discarded.

| Per-relayer cost | Scales with |
|---|---|
| Watch set in memory (`O(D)`, or `O(K·D/N)` rank-bounded) | D |
| Ingest intent feed | D |
| Funding detection — `Transfer` sub (event) / `balanceOf` per intent (poll) | T (event) / D per poll (interim) |
| Rank a funded deposit (O(N) hashes, ≈ free) | N |
| **Sweep deposits** (gas, L1 txs, own-EOA nonce) — **`O(D/N)`** | **shrinks with N** |

Three points: **(1)** sweep work per relayer shrinks 1/N — the scale-out lever.
**(2)** awareness doesn't shrink — every relayer watches all D for failover; this
is the leaderless tax. **(3)** N is computationally free; its real cost is
operational (N gas-funded EOAs, N detection streams).

**Rank-bounded watching (when N grows):** a relayer watches only deposits where
it ranks **≤ K** (failover depth, e.g. 3) → `O(K·D/N)` awareness, still tolerates
K−1 simultaneous primary failures. Not needed at small N.

**Binding constraint:** whether `D/N` sweeps fit one EOA's tx rate. If the fleet
falls behind, D grows — the signal to add relayers. D stays small because
deposits drain in ~15s once swept.

## 7. Fairness & incentives

**Distribution is uniform by construction:** keccak as a random oracle makes each
relayer the primary with probability exactly 1/N. Rendezvous neutralizes the
advantages that would let one relayer grab more:
- faster hardware / connectivity → no edge (assignment is by hash, not speed);
- grinding a favourable EOA → no aggregate edge (deposit addresses are
  unpredictable; every EOA wins 1/N across the stream);
- **Sybil (one operator, many EOAs) → the one real vector.** The guarantee holds
  **iff membership is one-identity-per-operator** — enforced by the registry (§8),
  curated today, stake-gated later.

Hoarding isn't even incentivized today: sweeping costs gas and earns nothing, so
grabbing >1/N is pure cost. The real risk is the opposite — **shirking** — which
steal-on-timeout (§4) covers.

**[TBC — product/protocol] External incentive model.** With no reward, only
altruistic/partner operators run relayers. Real external participation needs a
sweep reward — and the moment there's a reward, hoarding becomes profitable and
you need an eligibility rule (only the rendezvous-assigned primary, or first
valid sweep, earns it) administered by an on-chain registry (§8). This decision
gates whether the stake-registry work happens.

## 8. Membership registry + CI/CD

Rendezvous needs all instances to agree on **one broad set** — the same
membership, from one source. Publish it; do **not** gate on it (factory stays
permissionless).

**Source of truth — the address registry.** `relayers` per network, alongside
`l1Addresses`:

```json
{ "l1Addresses": { "testnet": { "token","portal","factory" } },
  "relayers":    { "testnet": ["0xEOA1", "0xEOA2", ...] } }
```

The sweeper fetches both the set and the L1 addresses from
`ADDRESS_REGISTRY_URL` on boot (implemented: `src/sweeper/registry.ts`, mirrors
`ContractService`'s `/latest.json` → `<version>.json` pointer resolution).
`RELAYER_SET` / `FACTORY_ADDRESS` etc. env vars are **local-only overrides /
fallback**.

**CI/CD population.** The relayer set is **infra state, not contract state** —
the EOAs are the relayer KMS keys terraform provisions, so the update trigger is
a `terraform apply` (add/remove a relayer), not a contract deploy. Therefore:
1. terraform provisions N relayer KMS keys and exposes their ARNs as outputs;
2. a **post-`terraform apply` sync step** derives each EOA via the existing
   `iac/scripts/kms-eoa-address.mjs <arn>`;
3. it publishes the list to the registry and invalidates CloudFront.

Publish `relayers` as a **separate short-TTL object** (e.g.
`addresses/relayers.json`, `max-age=60`), **not** inside the immutable versioned
`deployed-contracts.json` — membership is mutable infra state with a different
lifecycle than the immutable contract snapshot, and needs fast propagation for
rendezvous agreement.

**Endgame [TBC timing]:** an on-chain `RelayerRegistry` (stake/slash) gives a
canonical chain-read set + Sybil resistance + the incentive layer (§7). Build it
when the external incentive model is decided, not before.

## 9. Signer & operators

The sweeper is **signer-agnostic** — it just needs a viem account
(`sweeper.ts::resolveSigner`, exactly-one-of):

| Operator | Signer | Deploy | Provisioning |
|---|---|---|---|
| **First-party (us)** | AWS KMS (`L1_EOA_KMS_KEY_ARN`, lazy-loaded) | ECS + terraform | us |
| **External** | raw key (`RELAYER_PRIVATE_KEY`) in `.env` | docker-compose | self-bootstrap |

Same code, same image path; only the signer config differs. External operators
self-configure from the public registry (set + addresses) + the public feed, so
their `.env` is minimal: **their key + their L1 RPC + `GATEWAY_URL` +
`ADDRESS_REGISTRY_URL` + `NETWORK`**. Key management is the operator's
responsibility (dedicated hot key, limited gas balance, rotation).

**[TBC — distribution] Public image.** The monorepo `bridge-relayer` image is
fine first-party (private ECR, `ENTRY=sweeper.ts`) but **cannot** be the public
artifact — it bakes in vendor/oxide, the SDK, PXE, etc. External operators need a
**dedicated, minimal, public** image (only the sweeper + its L1 deps). Open
choices: (a) bundle in place (esbuild) vs (b) extract to its own package; and
whether "run your own relayer" is a public product (→ signing/SBOM/own-package)
or a few partners (→ bundle is enough). Prereq either way: verify the sweeper's
import graph stays L1-only and publishable.

## 10. State model

Sweepers hold **no durable lifecycle state** — no DB, no cursor. In-memory only:
the watch set (rebuilt from the feed each tick) + `handled`/`firstSeenFunded`
(pruned to the live feed). On restart a sweeper re-fetches the feed, rebuilds the
watch set, re-subscribes to `Transfer` events, and re-derives assignments; the
reconcile tick's balance check re-catches anything funded while it was down — so
no backfill cursor is needed. This sidesteps the dual-DB ownership seam
(`sweep-pipeline-redesign.md` finding #5) for the sweep leg entirely; the only
durable state is the gateway's `stealth_addresses` + the chain.

## 11. Multi-resolver (forward-compat, not built)

The roadmap is **per-recipient resolvers** — each recipient sets their own
resolver, which holds their secret and publishes their recipient hashes. The
sweep side is already resolver-blind (public params only), so 1 → N resolvers is
**aggregation + discovery + auth of feeds**, not secret distribution. Shape the
registry for it now (near-zero cost) so the move is config, not migration:
1. **Namespace entries by resolver** — `resolver` field on each intent (one
   value today). *Done* in the feed schema.
2. **Uniform feed interface** — every resolver implements `/pending-sweeps`; the
   relayer merges all known resolvers' feeds (a singleton list today).
3. **`signature` field per intent** (no-op today) — when federated, a relayer
   accepts an intent only if signed by a registered resolver.
   `ObsidionStealthResolver` already has a `signer` key. *Field present* in the
   schema.

Resolver discovery (enumerable `resolvers[]`, mirror of §8) and grief/Sybil
controls are deferred — leave the hooks, don't build.

## 12. Per-component change list

| Component | Change |
|---|---|
| `StealthDepositFactory` / all L1 contracts | **none** (permissionless already) |
| L2 bridge / claim contracts | **Oxide** (lazy-claim machinery — not ours) |
| `ens-gateway` | add `GET /pending-sweeps` (public params, single-flight TTL cache + `Cache-Control`) *[done]*; retire `TransferListener` *dispatch*; stays minter + intent publisher |
| `bridge-relayer` → **sweeper** | new standalone `start:sweeper`: event-driven `Transfer`-sub detection + reconcile poll, rendezvous + steal-on-timeout, registry-sourced set/addresses, signer-agnostic *[done]* |
| `bridge-relayer` (claimer) | **dropped** — claim → Oxide lazy self-claim; existing eager claim stays only as the transition baseline |
| `SweepPoller` (gateway reconcile) | retire — chain events + stateless sweepers replace dispatch/reconcile for sweeps |
| address-registry | add `relayers[]` per network + CI/CD publication (§8) |
| terraform / CI/CD | N relayer KMS keys + ECS tasks; post-apply sync → `relayers.json` |

## 13. Failure modes

| Scenario | Outcome |
|---|---|
| Primary down | rank-1 backup sweeps after `T_steal`; bounded latency, no waste |
| Two relayers race (set skew / clock skew) | second `deploy` reverts (CREATE2 collision); recovery path; swept once |
| Third party / griefer sweeps | funds bridge normally; griefer pays gas; recipient still lazy-claims regardless of who swept |
| Sweeper crashes mid-`deploy` | tx lands (message created → claimable) or not (backup steals after `T_steal`) |
| Gateway down | no new intents; existing watched deposits still sweepable; factory permissionless (`stealth-bridge.md §7.3`) |
| Portal auto-paused | `deploy` succeeds but no `Deposit` emitted; detect via "`StealthDepositDeployed` seen but no `Deposit`" alarm; recover per `stealth-bridge.md §8.3` |
| Repeat deposit to an already-swept address | **Contract-level single-shot gap, inherited unchanged.** Constructor runs once; `deploy` reverts on the second; post-deploy funds are `refundAddress`-recoverable only, not re-bridged. The gateway's fresh-nonce-per-deposit convention sidesteps it; a real fix (`/resweep`) is orthogonal to this plan. |

## 14. To-verify

1. ✓ **Claim drivable from chain alone** (2026-06-08). `(amount, leafIndex,
   key, recipientHash)` are recoverable by `recipientHash` via
   `findHistoricalDepositEvent`; the in-process handoff isn't load-bearing. The
   leg split is in. (The off-chain claimer this fed is superseded by lazy claim;
   the seam stands for crash-recovery + transition.)
2. ✓ **Feed privacy** (2026-06-08). `/pending-sweeps` is an allowlist projection;
   a BTT test plants sentinels in every private field and asserts none leak.
3. **`T_steal` calibration** — measure L1 inclusion p99 so the steal timer never
   fires on a healthy-but-slow primary.
4. **Set propagation window** — how stale can `relayers.json` be across instances
   before churn matters (bounded by the chain backstop; quantify + set the TTL).
5. **Per-instance EOA funding policy** at expected deposit rate.
6. **Withdrawals** — `withdraw(...)` is also permissionless; the L1 finalize leg
   likely follows the same rendezvous fleet (same EOA pool, separate watch set).
   Confirm and scope.

## 15. Open decisions (TBC)

- **Public image structure (§9):** bundle-in-place vs own package; public product
  vs a few partners.
- **External incentive model (§7):** whether/what reward — gates the on-chain
  stake-registry (§8 endgame).
- **Oxide-owned (tracked elsewhere):** lazy-claim L2 design — specifically the
  "record pending claim" step must not require relayer L2 writes, and the
  transition/fallback claimer for in-flight + pre-upgrade deposits.

## 16. Roadmap

| Phase | Scope | Status |
|---|---|---|
| 0 | Leg split (`sweepStealthDeposit` / `resolveSweptDeposit` / `claimSweptDeposit`) | **done** |
| 1 | `GET /pending-sweeps` public feed + privacy test | **done** |
| 2 | Standalone sweeper — rendezvous, registry-sourced set/addresses, signer-agnostic | **done** |
| 3 | Event-driven detection (per-relayer `Transfer` sub + reconcile poll) | **done** |
| 4 | Gateway marks swept from on-chain `StealthDepositDeployed` (keeps the feed bounded); retire dispatch/`SweepPoller` | next (load-bearing for scale, §5) |
| 5 | CI/CD `relayers[]` publication; terraform N KMS keys + N ECS tasks | next |
| 6 | External-operator image + compose stack | next (pending §9 TBC) |
| 7 | Rank-bounded watching; `T_steal` calibration; withdrawals fleet | as N grows |
| — | On-chain `RelayerRegistry` + incentive | gated on §7 TBC |
