/**
 * Where one onboarding's time and calls go, at concurrency 1, plus how far the receipt cache
 * actually collapses a client's polling.
 *
 * Read the substitution block the profile prints before quoting a duration from it. Three hops are
 * local stand-ins whose production cost is a network round trip — the domainOwner signer, the L1
 * client, and Pimlico itself — so they are reported as counts, and the steps that contain them
 * carry no upstream latency. The durations that ARE real are the service's own work: the P-256
 * gate, the ledger statements, and the loopback HTTP around them.
 *
 * Both scenarios emit a report rather than asserting thresholds; the assertions pin the SHAPE —
 * which calls happen, how many, and that they are the same every time — which is what has to hold
 * before any number means anything.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { type Hex, keccak256, toBytes } from "viem"

import {
  type LoadApp,
  type LoadDevice,
  type PimlicoStub,
  type PoolMetrics,
  type QuerySample,
  type StepTiming,
  buildLoadApp,
  forwardedFor,
  instrumentPool,
  limiterRefusals,
  mean,
  mintSubjects,
  onboard,
  percentile,
  postJson,
  resetLoadState,
  startEventLoopMonitor,
  stubPimlicoServer,
  withServer,
} from "./harness.js"

/** The first onboarding pays TCP setup and JIT for the whole file, so it is not a sample. */
const WARMUP = 1
const SAMPLES = 5

/** The default sync client's own cadence — front-core `oxideRegistration.ts` RECEIPT_POLL_MS. */
const POLL_INTERVAL_MS = 1_000
const POLL_WINDOW_MS = 180_000
const POLLS = POLL_WINDOW_MS / POLL_INTERVAL_MS
/**
 * Pimlico bundles within a block or two; the production shape is pending for most of the window.
 * Odd, so the op lands on a poll that reaches upstream — landing behind a warm absent entry is
 * seen one poll later, which is the TTL's own staleness rather than anything to measure here.
 */
const LAND_AT_POLL = 159
/** Concurrent pollers on one hash — the fan-out the cache exists to collapse. */
const FANOUT = 25

const STEP_NAMES = ["attest/key", "domain/sign", "paymaster/sponsor", "bundler/bundle"]

let stub: PimlicoStub
let load: LoadApp
/** The limiter pool is a second pool the request path pays into; U1 instruments only the ledger. */
let limiterMetrics: PoolMetrics

beforeAll(async () => {
  stub = await stubPimlicoServer()
  load = await buildLoadApp(stub)
  limiterMetrics = instrumentPool(load.limiterPool)
})

afterAll(async () => {
  limiterMetrics?.stop()
  await load?.shutdown()
  await stub?.close()
})

beforeEach(async () => {
  // Limiter counts live in Postgres and carry across files, so "zero 429s" would otherwise
  // inherit budget spent by whatever ran before.
  await resetLoadState(load)
  limiterMetrics.reset()
  stub.reset()
})

// ── Sampling ────────────────────────────────────────────────────────────────

interface Sample {
  steps: StepTiming[]
  mintMs: number
  mints: { step: string; ms: number }[]
  pimlico: Record<string, number>
  l1: { readContract: number; getBlock: number }
  ledgerAcquireMs: number[]
  ledgerClient: QuerySample[]
  ledgerPool: QuerySample[]
  limiterQueries: number
}

/** Everything the instrumentation holds for the onboarding that just ran, detached from it. */
function snapshot(steps: StepTiming[], mintMs: number, mints: Sample["mints"]): Sample {
  return {
    steps,
    mintMs,
    mints,
    pimlico: { ...stub.calls },
    l1: { ...load.l1Calls },
    ledgerAcquireMs: [...load.metrics.acquireMs],
    ledgerClient: [...load.metrics.clientQueries],
    ledgerPool: [...load.metrics.poolQueries],
    limiterQueries: limiterMetrics.poolQueries.length,
  }
}

// ── Formatting ──────────────────────────────────────────────────────────────

const f1 = (n: number): string => n.toFixed(1)

/** A left-aligned label then right-aligned cells, so a header and its rows line up. */
const row = (label: string, cells: (string | number)[]): string =>
  `    ${label.padEnd(24)}${cells.map((c) => String(c).padStart(10)).join("")}`

const statRow = (label: string, times: number[]): string =>
  row(label, [
    f1(mean(times)),
    f1(percentile(times, 50)),
    f1(Math.min(...times)),
    f1(Math.max(...times)),
  ])

const countRow = (n: number | string, what: string): string =>
  `      ${String(n).padStart(4)}x  ${what}`

/** Statement kinds, counted per onboarding rather than per run. */
function statementHistogram(samples: Sample[], pick: (s: Sample) => QuerySample[]): string[] {
  const byLabel = new Map<string, number[]>()
  for (const sample of samples) {
    for (const { label, ms } of pick(sample)) {
      const seen = byLabel.get(label) ?? []
      seen.push(ms)
      byLabel.set(label, seen)
    }
  }
  return [...byLabel.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([label, times]) =>
      countRow(f1(times.length / samples.length), `${f1(mean(times)).padStart(5)} ms  ${label}`),
    )
}

// ── Scenarios ───────────────────────────────────────────────────────────────

describe("onboarding profile", () => {
  it("profiles one onboarding: per-step durations, per-onboarding calls, and what is substituted", async () => {
    const devices = await mintSubjects(WARMUP + SAMPLES)
    const eventLoop = startEventLoopMonitor()
    const samples: Sample[] = []

    await withServer(load.app, async (base) => {
      for (const [index, device] of devices.entries()) {
        // Per-onboarding isolation: every sample starts from empty tables and zeroed counters, so
        // its counts are its own.
        await resetLoadState(load)
        limiterMetrics.reset()
        stub.reset()

        const result = await onboard(base, device)
        expect(result.bundle?.status).toBe(200)
        expect(result.steps.map((s) => s.step)).toEqual(STEP_NAMES)
        if (index >= WARMUP) samples.push(snapshot(result.steps, result.mintMs, result.mints))
      }
    })

    const delay = eventLoop.stop()

    // Shape first: the numbers below only mean something if every onboarding did the same work.
    const countVector = (s: Sample): string =>
      JSON.stringify([
        s.pimlico,
        s.l1,
        s.ledgerAcquireMs.length,
        s.ledgerClient.length,
        s.ledgerPool.length,
        s.limiterQueries,
      ])
    expect(new Set(samples.map(countVector)).size).toBe(1)

    const first = samples[0]
    // The client's own sponsor is two JSON-RPC calls: price the op, then sponsor it.
    expect(first.pimlico).toEqual({
      pimlico_getUserOperationGasPrice: 1,
      pm_sponsorUserOperation: 1,
      eth_sendUserOperation: 1,
    })
    // One EntryPoint.getUserOpHash at /bundler/bundle, one chain-clock read at /domain/sign.
    expect(first.l1).toEqual({ readContract: 1, getBlock: 1 })
    expect(first.mints).toHaveLength(3)
    // The claim reserve and `claimSlot` each take a dedicated client; `markSponsored` does not.
    expect(first.ledgerAcquireMs.length).toBeGreaterThanOrEqual(2)
    expect(first.ledgerPool.length).toBeGreaterThan(0)
    expect(first.limiterQueries).toBeGreaterThan(0)
    expect(limiterRefusals.count).toBe(0)

    const stepRows = STEP_NAMES.map((name) =>
      statRow(
        name,
        samples.map((s) => s.steps.find((step) => step.step === name)!.ms),
      ),
    )
    const totals = samples.map((s) => s.steps.reduce((sum, step) => sum + step.ms, 0))
    const mintRows = first.mints.map((mint, i) =>
      row(`feeds ${mint.step}`, [f1(mean(samples.map((s) => s.mints[i].ms)))]),
    )
    const mintTotal = f1(mean(samples.map((s) => s.mintMs)))
    const loopDelay = `mean ${f1(delay.meanMs)}, p99 ${f1(delay.p99Ms)}, max ${f1(delay.maxMs)}`

    console.log(
      [
        ``,
        `=== account-service onboarding profile — concurrency 1, ${SAMPLES} samples (+${WARMUP} warm-up) ===`,
        ``,
        `  client-observed step latency, ms — loopback HTTP plus service work, on the driver's own`,
        `  event loop. No upstream network is in any of it; see SUBSTITUTED HOPS below.`,
        row("step", ["mean", "p50", "min", "max"]),
        ...stepRows,
        statRow("all four steps", totals),
        ``,
        `  driver CPU, NOT service time — subtract from the totals above`,
        `  App-Attest assertion mint, ${mintTotal} ms per onboarding across three, ms each:`,
        ...mintRows,
        `  Only the domain/sign preimage is known before the run starts; the other two bind a prior`,
        `  response, so they are minted inside the measured section by necessity.`,
        ``,
        `  per-onboarding call counts`,
        `    Pimlico JSON-RPC (loopback stub)`,
        ...Object.entries(first.pimlico).map(([method, n]) => countRow(n, method)),
        `    L1 publicClient (SUBSTITUTED)`,
        countRow(first.l1.readContract, `readContract — EntryPoint.getUserOpHash`),
        countRow(first.l1.getBlock, `getBlock — the NameClaim deadline's chain clock`),
        `    domainOwner signatures (SUBSTITUTED)`,
        countRow(1, `EIP-712 NameClaim, one per reserved claim`),
        `    database round trips`,
        countRow(
          first.ledgerAcquireMs.length,
          `ledger pool  connect(), mean wait ${f1(mean(first.ledgerAcquireMs))} ms`,
        ),
        countRow(first.ledgerClient.length, `ledger pool  statements on a dedicated client`),
        countRow(first.ledgerPool.length, `ledger pool  statements straight off the pool`),
        countRow(first.limiterQueries, `limiter pool statements`),
        ``,
        `  ledger statements on a dedicated client — the claim reserve and claimSlot run here`,
        ...statementHistogram(samples, (s) => s.ledgerClient),
        `  ledger statements straight off the pool`,
        ...statementHistogram(samples, (s) => s.ledgerPool),
        ``,
        `  event-loop delay, ms: ${loopDelay}`,
        `  Floored by the histogram's 10 ms sampling resolution, so an idle loop still reads ~10.`,
        `  The driver mints assertions on this loop, so elevated delay disqualifies a run from`,
        `  binding-resource attribution rather than being corrected for.`,
        ``,
        `  SUBSTITUTED HOPS — counted, never timed`,
        `    domainOwner signer   privateKeyToAccount in this process. Production signs through AWS`,
        `                         KMS: a network round trip against an account-wide request quota,`,
        `                         so its cost belongs to the external-ceiling accounting.`,
        `    L1 publicClient      a fake answering getUserOpHash and the chain clock from memory.`,
        `                         Production is one JSON-RPC round trip per call.`,
        `    Pimlico              a loopback stub dialled at 0 ms. The COUNTS are real — they come`,
        `                         out of the client's own code — but paymaster/sponsor and`,
        `                         bundler/bundle above carry no upstream latency whatsoever.`,
        ``,
      ].join("\n"),
    )
  })

  it("reports the receipt-cache collapse ratio split by phase, with a same-hash fan-out control", async () => {
    const [device] = await mintSubjects(1)
    const phases = {
      pending: { polls: 0, upstream: 0 },
      landed: { polls: 0, upstream: 0 },
    }
    const upstreamCalls = (): number => stub.calls.eth_getUserOperationReceipt ?? 0
    const poll = (base: string, hash: Hex, who: LoadDevice) =>
      postJson(
        base,
        "/bundler/receipt",
        { userOpHash: hash },
        { "x-forwarded-for": forwardedFor(who) },
      )

    let fanoutUpstream = 0

    await withServer(load.app, async (base) => {
      const result = await onboard(base, device)
      expect(result.bundle?.status).toBe(200)
      const hash = result.bundle!.body.userOpHash as Hex

      // Only Date is faked: the loopback server, both pg pools and the step timers keep running on
      // real time, while the cache's TTL sees the client's 1s cadence across a 180s window.
      vi.useFakeTimers({ toFake: ["Date"] })
      try {
        for (let n = 1; n <= POLLS; n++) {
          if (n === LAND_AT_POLL) stub.land()
          const before = upstreamCalls()
          const res = await poll(base, hash, device)
          expect(res.status).toBe(200)
          const phase = res.body.receipt ? phases.landed : phases.pending
          phase.polls += 1
          phase.upstream += upstreamCalls() - before
          vi.setSystemTime(Date.now() + POLL_INTERVAL_MS)
        }
      } finally {
        vi.useRealTimers()
      }

      // Back to pending, against a hash nothing has polled yet: fan-out is the only collapse the
      // cache offers while an op is unsettled, so that is the phase worth controlling for.
      stub.reset()
      const fanoutHash = keccak256(toBytes("load-profile:fanout")) as Hex
      const burst = await Promise.all(
        Array.from({ length: FANOUT }, () => poll(base, fanoutHash, device)),
      )
      fanoutUpstream = upstreamCalls()
      expect(burst.every((r) => r.status === 200)).toBe(true)
      expect(burst.every((r) => r.body.receipt === null)).toBe(true)
    })

    // The client polls inside the absent-TTL, so every other poll is answered from memory and a
    // pending op reaches Pimlico once per TTL however fast the client asks.
    expect(phases.pending.polls).toBe(LAND_AT_POLL - 1)
    expect(phases.pending.upstream).toBe(Math.ceil(phases.pending.polls / 2))
    // A landed receipt is terminal, so the whole tail of the window is answered from memory.
    expect(phases.landed.polls).toBe(POLLS - LAND_AT_POLL + 1)
    expect(phases.landed.upstream).toBe(1)
    expect(fanoutUpstream).toBe(1)
    expect(limiterRefusals.count).toBe(0)

    const ratio = (p: { polls: number; upstream: number }): string =>
      `${f1(p.polls / Math.max(p.upstream, 1))} : 1`
    const fanout = { polls: FANOUT, upstream: fanoutUpstream }
    const upstreamTotal = phases.pending.upstream + phases.landed.upstream
    const cadence = `${POLL_INTERVAL_MS / 1000}s cadence over a ${POLL_WINDOW_MS / 1000}s window`

    console.log(
      [
        ``,
        `=== POST /bundler/receipt upstream collapse — ${cadence} ===`,
        ``,
        row("phase", ["polls", "upstream", "ratio"]),
        row("pending", [phases.pending.polls, phases.pending.upstream, ratio(phases.pending)]),
        row("landed", [phases.landed.polls, phases.landed.upstream, ratio(phases.landed)]),
        row("fan-out, one hash", [fanout.polls, fanout.upstream, ratio(fanout)]),
        ``,
        `  ABSENT_TTL_MS is 2000 (receiptCache.ts), above the client's ${POLL_INTERVAL_MS}ms cadence, so`,
        `  one client polling one pending op reaches Pimlico once per TTL rather than once per poll —`,
        `  the upstream rate is the server's to set. Fan-out collapses too: N callers on one hash cost`,
        `  one upstream call. Once the op lands the receipt is final and the rest of the window is free.`,
        `  A registration polling the full window costs ${upstreamTotal} upstream receipt calls, not ${POLLS}.`,
        ``,
      ].join("\n"),
    )
  })
})
