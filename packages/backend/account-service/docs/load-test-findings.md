---
title: "account-service onboarding: load-harness findings"
---

# account-service onboarding: load-harness findings

## Provenance

Everything below comes from `pnpm test:load` (`vitest.load.config.ts`) run twice, back to back, on
`souta/ult-519-load-harness` at `7bc1a46e1` with the load harness in the working tree. Node
v24.14.0, Apple M5 Max (18 cores), Postgres 16-alpine in a throwaway Docker container on port 5434
created and dropped by `test/globalSetup.ts`.

**These are not production figures.** The harness is in-process: the driver, the Express app and the
Pimlico stub share one event loop, and three production hops are local substitutes — the domainOwner
signer is `privateKeyToAccount` rather than AWS KMS, the L1 client is a fake answering from memory,
and Pimlico is a loopback JSON-RPC stub dialled at 0 ms. Substituted hops are reported as **counts,
never durations**. Every latency in this document is client-observed on the driver's own event loop
and bounds *our code*, not a user's end-to-end experience.

Result both runs: **11 passed, 1 failed**. The failure is the finding below.

---

## 1. A sponsored spend the ledger does not count

`POST /paymaster/sponsor` returns **200** while `sponsorship_quota.sponsored_at` is left **NULL**.
Reproduced on both runs, with identical shape.

| | run 1 | run 2 |
| --- | --- | --- |
| sponsor status | 200 | 200 |
| quota rows | 1 | 1 |
| `sponsored_at` | NULL | NULL |
| unsettled age at check, ms | 4036.0 | 4040.0 |
| swallowed errors | 1 | 1 |

The swallowed error, both runs:

```
[paymaster/sponsor] markSponsored failed: DeadlineExceeded()
```

### Cause

Three constants are ordered wrongly with respect to each other:

| constant | value | source |
| --- | --- | --- |
| `SETTLE_WRITE_DEADLINE_MS` | 2 000 ms | `src/services/paymaster/router.ts:53` |
| `ACQUIRE_TIMEOUT_MS` | 3 000 ms | `src/db/pool.ts:17` |
| `STATEMENT_TIMEOUT_MS` | 5 000 ms | `src/db/pool.ts:18` |

`markSponsored` runs under the settle write's own 2 s deadline (`router.ts:249`), but the pool
acquisition it is waiting on cannot fail for 3 s and the statement behind that cannot fail for 5 s.
The settle write therefore gives up a full second before the thing blocking it is even allowed to
error. `settle()` then swallows what it caught (`router.ts:247-253`), because bookkeeping is
designed never to displace a response the caller already earned.

### Consequence

The sponsorship happened and was paid for. It is not counted.

`claimSlot` returns `redrive` for any in-window row with `sponsored_at IS NULL` older than
`SETTLE_WINDOW_MS` (60 000 ms) — `PgSponsorshipQuotaStore.ts:100-115` — and `redrive`'s own doc
comment reads *"an abandoned slot re-owned after its settle window: same rights as `new`"*
(`:38-39`). The row is also still deletable by a lease-holding `releaseSlot`, which is guarded on
`sponsored_at IS NULL` (`:179`). So after a minute the same subject can spend the slot again against
money that already moved. The per-subject Sybil bound the ledger exists to enforce silently
under-counts. No later code path settles the row.

### Pool exhaustion is only the proxy

The harness reaches this window by holding all ten ledger connections while the sponsor RPC is
parked, but **the pool is not the cause — any database stall over 2 s strands the row identically.**
An RDS failover, a lock storm, a vacuum pause or a slow statement reproduces it with no load at all.
That is what moves this from a load-test artifact to a production hazard.

Nothing on the wire reveals it: 200 to the client, one swallowed line in the logs. The assertion has
to be a database query, which is why the harness makes it one.

### Resolved

Only the second half of the obvious fix works. Raising `SETTLE_WRITE_DEADLINE_MS` above
`ACQUIRE_TIMEOUT_MS` converts the failure rather than removing it: the harness holds the pool past
the acquisition timeout, so a longer deadline just turns `DeadlineExceeded` into a pool-acquisition
error and the row is stranded either way. Landing the write requires retrying it.

The inline attempt keeps its short deadline, so the response is still not held. What it cannot land
goes to a bounded background retry whose attempts sit above the acquisition plus statement budget,
and whose total wall clock — plus the sponsor deadline and the inline attempt — stays under the
settle window, since a write landing after the row was re-owned would stamp another request's slot.
`loadConfig` refuses a quota window below that same bound.

Two things cover what the retry cannot. A slot re-owned after its settle window no longer carries a
release right, so a stranded row can never be deleted back into budget. And the retention pass
stamps slots nothing is still settling, which makes the next claim a replay rather than a re-own —
without that, each re-own refreshed `granted_at` and pushed the row's expiry out again.

Case B now measures the settle landing rather than the row it stranded: 3.8 s from grant to record
against a 60 s window, with the pool held for 3.75 s.

---

## 2. A credential-store outage reads as a bad credential

Separate finding, from the same saturation family. Holding the ledger pool *before* the request
arrives kills it at the gate instead: `AppAttestVerifier` reads `app_attest_keys` off the same pool,
so the request never reaches the quota ledger.

| | run 1 | run 2 |
| --- | --- | --- |
| status | 401 `credential verification failed` | same |
| waited, ms | 3005.2 | 3005.2 |
| quota rows created | 0 | 0 |

```
[credential:app-attest] verification failed: Error(timeout exceeded when trying to connect)
```

`requireCredential` maps a verifier fault and a store fault into the same catch and the same 401. A
store outage is therefore indistinguishable on the wire from a forged assertion, and carries **no
`Retry-After`**.

The 3005 ms wait is the pool's acquisition timeout, spent inside the gate.

### What this does NOT cost

An earlier draft of this section claimed a client would "re-enrol the device rather than back off",
turning the stall into a burst of re-enrolment traffic. That was never verified and it is wrong:
`AccountServiceAttestClient.ensureRegisteredKey` returns the persisted key id before generating
anything, so an already-enrolled device does not re-enrol in response to a gate 401. The claim is
recorded here only because it was load-bearing in deciding what to fix.

What the defect actually costs is narrower and still real: an outage is reported in the wrong status
class with no backoff signal, and its rate cannot be separated from a forgery rate — which is what
makes monitor #5 below impossible to build.

### Resolved

The four reads the gate performs carry `CredentialStoreUnavailable`; the gate branches on that type
and answers `503` + `Retry-After`, keeping `401` for every credential that genuinely failed. The two
classes log under separate prefixes — `store unavailable:` and `verification failed:` — which is what
makes monitor #5 buildable. Case A now asserts the 503 and the header.

Deliberately unchanged: enrolment (`POST /attest/key`) still answers a generic `500`. It has no
verification failure to be confused with, and the client regenerates its key and attestation on any
failed registration, so the status makes no difference to what a retry costs.

**Client follow-up.** A gate 503 lands three different ways in
`packages/front-core/src/oxide/oxideRegistration.ts`, so the backoff benefit is only partly realised:

| Path | What a 503 does |
| --- | --- |
| Foreground sign/sponsor — the synchronous flow and the optimistic session's `claimSponsorSign` | surfaces to the caller; every non-409 is rethrown |
| Resume sign/sponsor | honours `Retry-After` — the only branch that reads it |
| Bundle | `postBundle` classifies it as `ambiguous`, dropping `retryAfterSec`; both paths then use the fixed receipt-poll delay, which exceeds five seconds by accident rather than by reading the header |

None of that is a regression — those requests surface today's 401 just as hard — but honouring the
header on the foreground and bundle paths is client work this change does not do.

---

## 3. Race exposure across the whole chain (R1b)

36 onboardings — 12 concurrent distinct subjects × 3 cohorts — through the real middleware chain
with all three retention sweeps firing underneath. Every invariant held on both runs.

| | run 1 | run 2 |
| --- | --- | --- |
| onboardings | 36 | 36 |
| admitted sponsors | 36 | 36 |
| in-window quota rows | 36 | 36 |
| unsettled rows | 0 | 0 |
| distinct statuses | 200, 201 | 200, 201 |
| PK violations | 0 | 0 |
| limiter 429s | 0 | 0 |
| claim `SWEPT` retries | 0 (36 inserts / 36 reserves) | 0 |
| sweep passes | 10 (5 000 claims + 5 000 quota deleted) | 10 |
| two-clock control rows surviving | 50 of 50 | 50 of 50 |
| logged errors | 0 | 0 |

The `SWEPT` retry path — a sweep deleting a conflicting `domain_claims` row in the gap after
`ON CONFLICT DO NOTHING` takes no lock, forcing the caller onto a fresh connection
(`PgClaimStore.ts:147-150`) — did not fire at this concurrency. Recorded as not-observed, not as
absent.

The two-clock control cohort (chain deadline lapsed, wall clock fresh) survived every pass, so the
claim sweep's `deadline AND created_at` conjunction is doing what it exists to do.

### Binding-resource signals

Server-side only. Client latency carries the driver's own CPU and is excluded from attribution.

| signal | run 1 | run 2 |
| --- | --- | --- |
| ledger `connect()` p99, ms | 2.5 (n 72, p50 0.0) | 1.9 (n 72, p50 0.0) |
| `pool.waitingCount` | max 2, mean 0.3 | max 3, mean 0.3 |
| event-loop delay, mean / p99 ms | 11.0 / 14.8 | 10.9 / 14.1 |

The slowest statements were the two sweep `DELETE`s (~9.5 ms p99) ahead of the gate's own
`app_attest_keys` read and counter CAS (~8.3 ms p99, 108 of each — three per onboarding).

Event-loop delay is floored by the histogram's 10 ms resolution, so ~11 ms mean is an idle reading
rather than a signal. Nothing here indicates the ledger pool was near its limit at this concurrency:
a max `waitingCount` of 2-3 against 10 connections is a pool with headroom.

---

## 4. Sweep contention

5 000 back-dated rows per table, all three sweeps fired concurrently against the app's own store
instances while 12 onboardings run, compared against a quiet baseline of 12.

| | run 1 | run 2 |
| --- | --- | --- |
| quiet sponsor p50 / p99, ms | 32.8 / 37.1 | 29.7 / 37.8 |
| contended sponsor p50 / p99, ms | 32.0 / 39.6 | 31.5 / 38.0 |
| **p99 delta** | **+2.5 ms (6.7%)** | **+0.2 ms (0.5%)** |
| sweep passes | 7 | 7 |
| pass duration p50 / p99, ms | 7.9 / 12.4 | 8.1 / 13.4 |
| rows deleted per sweep | 5 000 claims, 5 000 quota, `x_sessions` 5 000→0, `x_oauth_handshakes` 5 000→0 | same |
| sweep failures | 0 | 0 |

**At this sample size the delta is noise, not signal.** It moved from +6.7% to +0.5% between two
consecutive runs of the same code on the same machine; twelve samples per column cannot separate a
2 ms effect from run-to-run variance. The honest reading is "no measurable contention observed",
not "contention is 6.7%".

Two things make even that weak reading conservative in the right direction:

- Every sweep deleted a non-zero count, so the comparison is not a false all-clear from a sweep that
  matched nothing.
- The harness dialled the sweep interval to **5 ms**. The deployed cadence is
  `RETENTION_SWEEP_INTERVAL_MS = 600 000` (`app.ts:59`) — five orders of magnitude slower. Real
  sweep pressure is far below what was tested and still showed nothing.

Note the sponsor p50 here (~30 ms) is much larger than the concurrency-1 profile (~7 ms) because
these twelve requests are in flight together on one event loop. That gap is about concurrency, not
about sweeps; both columns carry it equally.

---

## 5. What one onboarding costs (profile, concurrency 1)

Five samples after one warm-up. Client-observed, loopback HTTP plus service work, no upstream
network anywhere in it.

| step | run 1 mean | run 2 mean |
| --- | --- | --- |
| `attest/key` | 2.2 ms | 2.5 ms |
| `domain/sign` | 4.3 ms | 4.7 ms |
| `paymaster/sponsor` | 6.3 ms | 7.4 ms |
| `bundler/bundle` | 4.0 ms | 4.0 ms |
| **all four steps** | **16.8 ms** | **18.6 ms** |

App-Attest assertion minting is driver CPU, not service time, and is timed separately: 0.7 ms per
onboarding across three assertions. Only the `domain/sign` preimage is known before the run; the
other two bind a prior response and must be minted inside the measured section.

### Per-onboarding amplification

| hop | count | note |
| --- | --- | --- |
| `pimlico_getUserOperationGasPrice` | 1 | inside `PimlicoClient.sponsorUserOperation` |
| `pm_sponsorUserOperation` | 1 | — two JSON-RPC calls per sponsor |
| `eth_sendUserOperation` | 1 | per bundle |
| L1 `readContract` | 1 | EntryPoint `getUserOpHash` — **substituted** |
| L1 `getBlock` | 1 | NameClaim deadline chain clock — **substituted** |
| domainOwner EIP-712 signature | 1 | per reserved claim — **substituted** |
| ledger pool `connect()` | 2 | claim reserve + `claimSlot` |
| ledger statements on a dedicated client | 9 | 2.4 ms total |
| ledger statements straight off the pool | 9 | 3.3 ms total |
| limiter pool statements | 6 | durations not captured |

Substituted hops are counts only. In production the domainOwner signature is an AWS KMS `Sign` round
trip (the key is `ECC_SECG_P256K1`, `src/signers/kmsAccount.ts`), and each L1 call is a JSON-RPC
round trip. Their real cost belongs to §7, not to the table above.

**Ledger statements on a dedicated client** — the claim reserve and `claimSlot`:

| statement | count | mean ms | total |
| --- | --- | --- | --- |
| `BEGIN` | 2 | 0.2 | 0.4 |
| `COMMIT` | 2 | 0.2 | 0.4 |
| `INSERT INTO domain_claims` | 1 | 0.4 | 0.4 |
| `SELECT pg_advisory_xact_lock(…)` | 1 | 0.2 | 0.2 |
| `SELECT sponsored_at, …` | 1 | 0.4 | 0.4 |
| `SELECT COUNT(*) AS used, …` | 1 | 0.3 | 0.3 |
| `INSERT INTO sponsorship_quota` (claimSlot) | 1 | 0.3 | 0.3 |
| **subtotal** | **9** | | **2.4 ms** |

**Ledger statements straight off the pool:**

| statement | count | mean ms | total |
| --- | --- | --- | --- |
| `SELECT public_key, counter … FROM app_attest_keys` | 3 | 0.3 | 0.9 |
| `UPDATE app_attest_keys SET counter …` | 3 | 0.4 | 1.2 |
| `INSERT INTO app_attest_keys` | 1 | 0.4 | 0.4 |
| `UPDATE domain_claims SET status='issued'` | 1 | 0.4 | 0.4 |
| `INSERT INTO sponsorship_quota` (markSponsored) | 1 | 0.4 | 0.4 |
| **subtotal** | **9** | | **3.3 ms** |

Three `app_attest_keys` read+CAS pairs per onboarding, one per gated route. That is the single
largest repeated cost on the ledger pool.

### Receipt cache: the memoization does far less than assumed

Driven at the client's real cadence — `RECEIPT_POLL_MS` = 2 s over a 180 s window, landing at poll
80. Identical on both runs.

| phase | polls | upstream calls | ratio |
| --- | --- | --- | --- |
| pending | 79 | 79 | **1.0 : 1** |
| landed | 11 | 1 | 11.0 : 1 |
| fan-out, one hash, 25 concurrent callers | 25 | 1 | 25.0 : 1 |

**A full-window registration costs ~80 upstream receipt calls, not ~90 — and not "a handful".**

`ABSENT_TTL_MS = 2 000` (`src/services/bundler/receiptCache.ts:15`) is exactly the client's own poll
interval, so a lone poller on a pending op misses the cache on every single poll. The cache saves
nothing at all until the op lands. This corrects the assumption that memoization collapses ~90 calls
to a few: the collapse only appears once the receipt is final (terminal, so the whole tail is free)
or across concurrent callers on one hash.

The cache's real leverage is **fan-out**, not memoization over time — 25 simultaneous callers on one
hash collapse to one upstream call.

**Follow-up candidate:** `ABSENT_TTL_MS` sized at or just above the client's poll interval means the
pending phase is uncached by construction. Raising it trades receipt freshness for upstream volume;
worth a decision rather than an accident.

### Resolved

`RECEIPT_POLL_MS` moved to 1 s, under the unchanged `ABSENT_TTL_MS = 2 000`, so every other poll is
answered from memory:

| phase | polls | upstream calls | ratio |
| --- | --- | --- | --- |
| pending | 158 | 79 | **2.0 : 1** |

Upstream volume per registration is unchanged — ~80 calls either way — because the TTL rather than
the client now sets the cadence, and the TTL did not move. What changed is who decides it. A client
polling faster than the TTL (an old build, a retry storm, a bug) can no longer raise the bill, and
the honest path no longer sits exactly on the miss boundary, where jitter or a fixed-rate timer
would flip the hit rate unpredictably.

The freshness/volume trade is still unexercised: raising `ABSENT_TTL_MS` is what reduces the bill,
and it costs receipt staleness. Polling faster than the TTL buys no fresher answer — a cached
"absent" carries no new information — so the client interval is a UI knob, not a latency one.

---

## 6. Safety factor against 1k signups/day (R3)

Derived arithmetically from §5's measured per-step costs and the pool size. **Not measured** — no
throughput curve was generated, deliberately: a closed-loop generator stops offering load exactly
when the service slows, so its knee would understate queueing and its p99 would not be comparable to
a production one.

### Peak model

1 000 signups/day is **0.0116 rps** averaged flat. Nobody arrives flat, so the model has to state a
concentration. The one used here:

> **20% of a day's signups arrive inside a 10-minute window** — a launch post or campaign burst.
> 200 signups / 600 s = **0.333 rps**.

### Ceiling A — ledger pool (the arithmetic R3 asks for)

A ledger connection is occupied for the sum of the statements it runs: 2.4 ms on a dedicated client
plus 3.3 ms off the pool = **5.7 ms of connection-time per onboarding**. With
`LEDGER_POOL_MAX = 10` (`src/db/pool.ts:26`):

```
10 connections / 0.0057 s per onboarding = 1 754 onboardings/s
```

This is optimistic in one known direction: a dedicated client is held across the client-side gaps
between `BEGIN` and `COMMIT`, not only during the statements, so true occupancy is somewhat above
5.7 ms.

The limiter pool is the runner-up: 6 statements per onboarding on `LIMITER_POOL_MAX = 5`. Their
durations were not captured. *Estimating* at the ledger's observed ~0.37 ms/statement gives
6 × 0.37 = 2.2 ms on 5 connections ≈ 2 270/s — within ~1.3× of the ledger pool. So the ledger pool
binds first, but not by a comfortable margin; if per-statement costs shift, the two swap easily.

### Ceiling B — the no-overlap floor

The event loop is shared and single-threaded, and the harness cannot separate CPU from I/O wait
inside a step, so a CPU ceiling is not derivable from these numbers. What *is* derivable is a
worst-case floor: assume **zero** concurrency benefit and serialize whole onboardings end to end at
the slower run's 18.6 ms:

```
1 / 0.0186 s = 54 onboardings/s
```

Nothing can be slower than fully serialized, so the true internal ceiling lies between 54/s and
1 754/s. The concurrency-12 observation supports something in between: sponsor latency inflated
~4.5× at 12 in flight (7 ms → ~32 ms), which is partial overlap, not full serialization — and part
of that inflation is the driver's own assertion minting on the same loop.

### Safety factors

| peak model | rps | vs pool ceiling (1 754/s) | vs no-overlap floor (54/s) |
| --- | --- | --- | --- |
| flat, 1 000/day | 0.0116 | 151 000× | 4 600× |
| **20% in 10 min (chosen)** | **0.333** | **5 300×** | **160×** |
| 50% in 5 min | 1.67 | 1 050× | 32× |
| entire day in 60 s | 16.7 | 105× | 3.2× |

### Sensitivity

The chosen model is arbitrary; the conclusion is not. Even reading the pessimistic column and a
physically absurd peak — every signup for a whole day inside one minute — the floor is still 3.2×.
Across the whole plausible range the margin spans four orders of magnitude and **no decision changes
anywhere in it.** No capacity work on our own tiers is warranted at this target.

That is a statement about our code only. §7 finds an external ceiling roughly three orders of
magnitude tighter, which is where the capacity question actually lives.

Recompute when a step cost changes: `ceiling = LEDGER_POOL_MAX / (dedicated_ms + pool_ms) × 1000`,
with the two subtotals read straight off §5's statement tables.

**This bounds our code, not the user experience.** The harness has no upstream latency in it at all.
End-to-end onboarding time is dominated by hops this harness stubs — Pimlico, KMS, L1 — and by
inclusion, none of which this number speaks to.

---

## 7. External ceilings (R5)

Recorded from published documentation and account settings, never by generating load. Load-testing a
metered third party spends real money, risks throttling a production key, and measures someone
else's infrastructure.

**Headline: Pimlico is the nearest ceiling by roughly three orders of magnitude, and receipt polling
— not sponsorship — is what consumes it.**

### Pimlico

Published tiers (docs.pimlico.io/guides/pricing, corroborated by pimlico.io/pricing):

| tier | rate limit | monthly allowance |
| --- | --- | --- |
| Free | 500 requests/min | 1 000 000 credits |
| Pay-as-you-go | 5 000 requests/min | 10 000 000 credits, then $1 / 100 000 |
| Enterprise | custom | custom |

Pimlico publishes requests **per minute**, not per second, and meters volume in proprietary
"credits" (an unsponsored userOp ≈ 750 credits, a sponsored one ≈ 1 050).

> **Which tier our key is on: unknown — check the Pimlico dashboard.** The tier table is public; our
> account's tier is not inferable from it. Do not assume pay-as-you-go.

Now apply §5's measured counts. One registration costs **3 sponsor/bundle calls plus one receipt
call per poll until the op lands**:

| landing behaviour | receipt calls | total Pimlico requests |
| --- | --- | --- |
| lands in 2 polls (typical — Pimlico bundles within a block or two) | 2 | **5** |
| the profile's modelled case, lands at poll 80 of 90 | 80 | **83** |

Against the §6 peak model of 0.333 registrations/s:

| per-registration cost | requests/min at peak | vs Free (500/min) | vs PAYG (5 000/min) |
| --- | --- | --- | --- |
| 5 (fast landing) | 100 | 20% | 2% |
| 83 (slow landing) | 1 659 | **3.3× over** | 33% |

Inverted, the ceiling in registrations: the free tier saturates at ~6 registrations/min (0.1 rps)
and pay-as-you-go at ~60/min (1.0 rps) if ops land slowly. Set against §6's internal ceiling of
~1 754/s, **Pimlico binds roughly 1 750× sooner than anything in our own code.** Every capacity
question that matters is on this line, not on the pool.

Two things follow:

- The receipt cache's fan-out collapse does not help here. Fan-out only collapses concurrent callers
  on *one* hash; distinct users have distinct hashes, so N registrations cost N × polls regardless.
  This is what makes §5's `ABSENT_TTL_MS` observation a cost item and not just a curiosity — it, and
  no longer the client's cadence, sets the per-registration upstream count, and raising it reduces
  this bill close to linearly.
- The exposure scales with how long ops stay pending, which is Pimlico's inclusion latency and not
  under our control. Slow chain conditions raise our request rate at exactly the moment they raise
  everyone's.

### AWS KMS

The domainOwner signer is an `ECC_SECG_P256K1` key doing `Sign` (`src/signers/kmsAccount.ts`), which
falls in the ECC cryptographic-operations bucket.

| quota | value |
| --- | --- |
| Cryptographic operations (ECC and SM2) request rate | **1 000 requests/s** |
| Scope | shared across **all callers in the account and region**, Sign + Verify combined |
| Regional variation | none for ECC (unlike the symmetric-key quota) |
| Adjustable | yes, via Service Quotas |

Source: [KMS request quotas](https://docs.aws.amazon.com/kms/latest/developerguide/requests-per-second.html),
raised 500 → 1 000 in [July 2024](https://aws.amazon.com/about-aws/whats-new/2024/07/aws-kms-increases-default-service-quotas-cryptographic-operations).
The Developer Guide's inline narrative example still cites 300/s for ECC; that text predates the
increase — the quota table and the announcement are authoritative.

One `Sign` per onboarding (§5). At the peak model that is 0.333 Sign/s — **0.03% of the quota.** Not
a constraint on its own.

The one caveat worth carrying: the quota is **account-wide and region-wide**, so it is shared with
every other KMS consumer in the same account. Our share is negligible; someone else's may not be.
Our account's *current effective* value (if an increase was ever requested) is unknown — check the
Service Quotas console.

### X OAuth

| endpoint | limit | status |
| --- | --- | --- |
| `GET /2/users/me` | 75 requests / 15 min, per user | published |
| `POST /2/oauth2/token` | — | **unknown — not published by X at all** |

Both are on the `/xauth` handshake path (`src/services/xauth/x_api.ts:10-11`).

`/2/users/me` at 75 per 15 minutes is a **per-user** budget, and one handshake spends one call, so
it is not a system-wide ceiling — it bounds a single user retrying, not our aggregate throughput.

`POST /2/oauth2/token` has **no published limit**. X's rate-limit reference has no authentication
section and no entry for this endpoint, and the endpoint returns no rate-limit headers, so the
figure is not obtainable from a dashboard either — it is genuinely unpublished. Developers do
report 429s from it. Any number quoted for it elsewhere is a guess and is not cited here.

> X moved to pay-per-use as the default in February 2026; legacy Basic/Pro subscriptions persist for
> existing subscribers only. **Which billing model our app is on: unknown — check the dashboard.**
> That governs monthly volume and cost, and applies on top of the 15-minute windows above.

### Summary

| ceiling | limit | our peak draw | verified? |
| --- | --- | --- | --- |
| Pimlico (PAYG) | 5 000 req/min | 1 659 req/min worst case | tiers published; **our tier unknown** |
| Pimlico (Free) | 500 req/min | 1 659 req/min worst case — **over** | as above |
| AWS KMS ECC Sign | 1 000 req/s, account-wide | 0.333 req/s | published |
| X `/2/users/me` | 75 / 15 min per user | 1 per handshake | published |
| X `/2/oauth2/token` | unknown | 1 per handshake | **not published** |
| Our ledger pool (§6) | ~1 754 onboardings/s | 0.333/s | derived from measurement |

---

## 8. Monitoring recommendations (R7)

Derived from what actually bound and from the two defects above. The first is the important one: the
§1 defect is invisible to every existing signal.

### 1. Unsettled `sponsorship_quota` row age — **new, highest value**

The §1 defect produces a 200, no error metric, and one swallowed log line. The only durable evidence
is the row itself.

```sql
SELECT count(*) AS stranded,
       max(EXTRACT(EPOCH FROM (clock_timestamp() - granted_at))) AS oldest_seconds
  FROM sponsorship_quota
 WHERE sponsored_at IS NULL
   AND granted_at < clock_timestamp() - interval '60 seconds';
```

Alert on any row older than `SETTLE_WINDOW_MS` (60 s). In normal operation this is empty: an
in-flight slot settles within the sponsor deadline plus the settle retries, and the retention pass
stamps anything older. A row that persists past a sweep interval therefore means the retries were
exhausted or the process died holding them — the residual case, worth a page, since the spend is
real and uncounted even though the slot can no longer be re-owned or deleted.

### 2. Failed `markSponsored` / `releaseSlot` writes

Each failed attempt reports, and a settle abandoned for good reports once more under its own
prefix. Count them rather than leaving them in free text:

```
[paymaster/sponsor] markSponsored failed:
[paymaster/sponsor] releaseSlot failed:
[paymaster/sponsor] settle unrecorded,
```

The first two are the leading indicator: non-zero means bookkeeping is being retried, which is
survivable. The third is the standing damage and should be flat zero — it is the same condition #1
finds in the table, reported at the moment it happens.

### 3. Ledger pool `waitingCount`

The signal that precedes both saturation cases. Observed max 2-3 against 10 connections under 12-way
concurrency with sweeps running, so anything sustained near 10 is far outside anything measured
here. Export `pool.waitingCount` and `pool.totalCount` for both pools; alert on sustained
`waitingCount > 0`, since a queue at this traffic level should not exist at all.

Worth noting *why* this matters more than its distance suggests: `waitingCount` rising is what
converts a database slowdown into the §1 defect. It is the alert that gives warning before spend
goes uncounted.

### 4. Retention sweep pass duration

Measured 7.9-13.4 ms p99 per pass against a 5 000-row backlog per table at 5 ms intervals. In
production the cadence is 600 000 ms, so passes should be shorter and rarer. Alert if a pass exceeds
a second, which would mean the backlog is growing faster than `CLEANUP_BATCH = 1 000` per pass
retires it — the sweeps hold ledger connections, so an unbounded backlog eventually feeds #3 and
then #1.

### 5. Gate refusals on gated routes, split by cause

Now splittable, which is most of why §2 was worth fixing. Count these two prefixes separately:

```
[credential:<kind>] store unavailable:
[credential:<kind>] verification failed:
```

A rising store-unavailable rate is a database problem; a rising verification-failed rate is an attack
or a client bug. They also differ on the wire now — 503 with `Retry-After` versus 401 — so either
signal works, but the log prefixes are the ones that survive a client retrying.

---

## 9. Follow-ups

| # | finding | suggested action |
| --- | --- | --- |
| 1 | ~~Settle write abandons before the acquisition it waits on can fail; spend goes uncounted~~ | **Resolved.** Bounded background retry, no release right on a re-owned slot, and a retention pass that stamps what nothing is still settling — see §1 |
| 2 | ~~Credential-store outage returns 401 with no `Retry-After`~~ | **Resolved.** The gate's four store reads carry a typed unavailability error; it answers 503 + `Retry-After` and logs under a separate prefix — see §2. Client-side handling of that 503 remains open |
| 3 | ~~`ABSENT_TTL_MS` equals the client poll interval, so the pending phase is uncached~~ — receipt polling is still what consumes the Pimlico budget | **Partly resolved.** The client polls at 1 s under the 2 s TTL, so the cache is load-bearing and the upstream rate is the server's to set rather than the client population's — see §5. Volume is unchanged; raising the TTL remains the lever on the binding external ceiling |
| 4 | Unsettled-row age is unmonitored | Ship monitor #1 above |
| 5 | Our Pimlico tier is unknown, and the free tier would be exceeded at the modelled peak | Confirm the tier in the dashboard; alert on Pimlico 429s |

Rows 1 and 2 are fixed, row 3 partly so; the rest are open. Every measurement above was taken before those fixes and
is kept as recorded — measuring a constant and moving it in the same pass makes both untrustworthy,
which is why each fix landed separately and the re-measured numbers appear in §1 and §2 rather than
replacing the tables.
