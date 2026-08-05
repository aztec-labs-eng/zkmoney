/**
 * The onboarding properties only concurrency can show, and the resource that binds when it does.
 *
 * Ledger-pool saturation splits into two cases that exercise different code and answer with
 * different statuses, so they are driven separately. A pool held from the START dies at the
 * credential gate — the gate reads the same pool — and never reaches the quota ledger. A pool
 * taken WHILE the sponsor RPC is parked is the case worth building a harness for: `claimSlot` has
 * already released its dedicated client, the sponsorship succeeds, and only the bookkeeping write
 * starves. The inline attempt gives up inside `SETTLE_WRITE_DEADLINE_MS` (2 s) so the caller is
 * not held; the record is then the background retry's job, and Case B measures whether it lands.
 *
 * Attribution is read from server-side signals — acquisition wait, `pool.waitingCount`, statement
 * timings — never from client-observed latency, which carries the driver's own CPU. Event-loop
 * delay is printed alongside: an elevated reading disqualifies a run from attribution rather than
 * being corrected for.
 */

import { performance } from "node:perf_hooks"
import type { PoolClient } from "pg"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { PackedUserOperation } from "@oxide/l1-contracts"

import { ASSERTION_HEADER } from "../../src/gating/appAttestCredential.js"
import { DOMAIN_SIGN_PREIMAGE } from "../../src/services/domain/router.js"
import {
  PAYMASTER_SPONSOR_PREIMAGE,
  sponsorRequestFingerprint,
} from "../../src/services/paymaster/router.js"
import { serializeUserOp } from "../../src/services/userOp.js"
import { ACQUIRE_TIMEOUT_MS } from "../../src/db/pool.js"
import { SETTLE_WINDOW_MS } from "../../src/stores/PgSponsorshipQuotaStore.js"
import { PgXSessionStore } from "../../src/stores/PgXSessionStore.js"
import {
  type EventLoopDelay,
  type HttpResult,
  type LoadApp,
  type LoadDevice,
  type OnboardResult,
  type PimlicoStub,
  buildLoadApp,
  forwardedFor,
  limiterRefusals,
  mean,
  mintAssertion,
  mintSubjects,
  onboard,
  onboardingOp,
  percentile,
  postJson,
  resetLoadState,
  startEventLoopMonitor,
  stubPimlicoServer,
  withServer,
} from "./harness.js"

// ── Constants the service keeps module-private ──────────────────────────────

/** `db/pool.ts` keeps this private. Case A's 503 is the drift detector: a larger pool answers 200. */
const LEDGER_POOL_MAX = 10
/** Long enough that the inline settle attempt has given up and a retry is waiting on the pool. */
const POOL_HOLD_MS = ACQUIRE_TIMEOUT_MS + 750

/** Concurrent distinct subjects per cohort, and how many cohorts. Interleaving, not throughput. */
const RACE_N = 12
const RACE_COHORTS = 3
const CONTENTION_BATCH = 12

/** Several times `CLEANUP_BATCH` (1 000), so the backlog outlives more than one full-batch pass. */
const SWEEP_SEED_ROWS = 5_000
/**
 * Claims whose chain deadline has lapsed but whose wall clock has not. The sweep needs BOTH, so
 * these must survive every pass — back-dating only `deadline` deletes nothing and would otherwise
 * reproduce a false all-clear.
 */
const SWEEP_CONTROL_ROWS = 50
/** Past the claim sweep's 24 h grace and the quota sweep's window + 1 h. */
const CLAIM_BACKDATE_SECONDS = 2 * 86_400
const QUOTA_BACKDATE_SECONDS = 3 * 86_400
/** Deployed cadence is ten minutes; these are the two pressures the scenarios want to compare. */
const SWEEP_BACKGROUND_MS = 25
const SWEEP_CONTENTION_MS = 5

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let stub: PimlicoStub
let load: LoadApp
/** The X-session sweep runs on the ledger pool too, but the harness mounts no X routes. */
let xSessionStore: PgXSessionStore

beforeAll(async () => {
  stub = await stubPimlicoServer()
  load = await buildLoadApp(stub)
  xSessionStore = new PgXSessionStore(load.ledgerPool)
})

afterAll(async () => {
  await load?.shutdown()
  await stub?.close()
})

beforeEach(async () => {
  // Limiter counts live in Postgres and carry across files, so "zero 429s" would otherwise
  // inherit budget spent by whatever ran before.
  await resetLoadState(load)
  await load.ledgerPool.query("TRUNCATE x_sessions, x_oauth_handshakes")
  stub.reset()
})

// ── Ledger reads ────────────────────────────────────────────────────────────

interface QuotaRow {
  subject: string
  granted_at: Date
  sponsored_at: Date | null
}

async function quotaRows(): Promise<QuotaRow[]> {
  const result = await load.ledgerPool.query(
    `SELECT subject, granted_at, sponsored_at FROM sponsorship_quota ORDER BY granted_at`,
  )
  return result.rows as QuotaRow[]
}

/** The count `claimSlot` decides on: every in-window row for any subject. */
async function inWindowQuotaCount(): Promise<number> {
  const result = await load.ledgerPool.query(
    `SELECT COUNT(*)::int AS n FROM sponsorship_quota
      WHERE granted_at > clock_timestamp() - make_interval(secs => $1)`,
    [load.config.sponsorshipQuotaWindowSeconds],
  )
  return result.rows[0].n as number
}

async function tableCount(table: string): Promise<number> {
  const result = await load.ledgerPool.query(`SELECT COUNT(*)::int AS n FROM ${table}`)
  return result.rows[0].n as number
}

// ── Forced saturation ───────────────────────────────────────────────────────

/** Check out every ledger client, so the next acquisition can only wait and then time out. */
async function holdLedgerPool(): Promise<{ release(): Promise<void> }> {
  const held: PoolClient[] = []
  for (let i = 0; i < LEDGER_POOL_MAX; i++) held.push(await load.ledgerPool.connect())
  return {
    release: async () => {
      for (const client of held) client.release()
      // pg hands a freed client to the next waiter on a later tick.
      await sleep(0)
    },
  }
}

// ── Driving the sponsor step alone ──────────────────────────────────────────

/** Everything ahead of the step under test: register the device key, then earn a name grant. */
async function prepareOp(base: string, device: LoadDevice): Promise<PackedUserOperation> {
  const xff = { "x-forwarded-for": forwardedFor(device) }
  const register = await postJson(
    base,
    "/attest/key",
    { keyId: device.keyId, attestation: device.attestation },
    xff,
  )
  expect(register.status).toBe(201)

  const assertion = await mintAssertion(
    device,
    DOMAIN_SIGN_PREIMAGE(device.nameHash, device.account),
  )
  const sign = await postJson(
    base,
    "/domain/sign",
    { keyId: device.keyId, nameHash: device.nameHash, userAddress: device.account },
    { ...xff, [ASSERTION_HEADER]: assertion },
  )
  expect(sign.status).toBe(200)
  return onboardingOp(device, sign.body)
}

/** A sponsor request for `op`. Minting is driver CPU, so callers do it before saturating anything. */
async function sponsorRequest(
  base: string,
  device: LoadDevice,
  op: PackedUserOperation,
): Promise<() => Promise<HttpResult>> {
  const assertion = await mintAssertion(
    device,
    PAYMASTER_SPONSOR_PREIMAGE(sponsorRequestFingerprint(op)),
  )
  const headers = {
    "x-forwarded-for": forwardedFor(device),
    [ASSERTION_HEADER]: assertion,
  }
  const body = { keyId: device.keyId, userOp: serializeUserOp(op) }
  return () => postJson(base, "/paymaster/sponsor", body, headers)
}

// ── Failure capture ─────────────────────────────────────────────────────────

/**
 * Settle and sweep faults never reach the wire: `settle` hands its error to the retry runner and the
 * sweeps log theirs, so `console.error` is the only place a primary-key violation or a starved write
 * announces itself. A credential-store fault is the exception — that one the gate reports as a 503.
 */
function captureErrors(): { lines: string[]; restore(): void } {
  const lines: string[] = []
  const spy = vi.spyOn(console, "error").mockImplementation((...args: any[]) => {
    // Constructor name, not `name`: the router's DeadlineExceeded sets neither name nor message,
    // and which of the two clocks fired is the whole point of reading these.
    const text = args.map((a) =>
      a instanceof Error ? `${a.constructor.name}(${a.message})` : String(a),
    )
    lines.push(text.join(" "))
  })
  return { lines, restore: () => spy.mockRestore() }
}

const pkViolations = (lines: string[]): string[] =>
  lines.filter((line) => /duplicate key value violates unique constraint/i.test(line))

// ── Retention sweeps ────────────────────────────────────────────────────────

/** Rows past every grace window, plus the two-clock control cohort that must outlive the sweeps. */
async function seedSweepBacklog(): Promise<void> {
  const pool = load.ledgerPool
  await pool.query(
    `INSERT INTO domain_claims
       (key_id, name_hash, user_address, nonce, deadline, status, attempts, created_at)
     SELECT 'sweep-dead:' || i, sha256(convert_to('dead' || i, 'UTF8')),
            sha256(convert_to('addr' || i, 'UTF8')), i,
            EXTRACT(EPOCH FROM now())::bigint - $2, 'issued', 1, now() - make_interval(secs => $2)
       FROM generate_series(1, $1::int) AS i`,
    [SWEEP_SEED_ROWS, CLAIM_BACKDATE_SECONDS],
  )
  await pool.query(
    `INSERT INTO domain_claims
       (key_id, name_hash, user_address, nonce, deadline, status, attempts, created_at)
     SELECT 'sweep-control:' || i, sha256(convert_to('ctl' || i, 'UTF8')),
            sha256(convert_to('addr' || i, 'UTF8')), i,
            EXTRACT(EPOCH FROM now())::bigint - $2, 'issued', 1, now()
       FROM generate_series(1, $1::int) AS i`,
    [SWEEP_CONTROL_ROWS, CLAIM_BACKDATE_SECONDS],
  )
  // Settled, so the seeded backlog cannot be mistaken for a stranded row by the R1b invariant.
  await pool.query(
    `INSERT INTO sponsorship_quota (subject, account, nonce, lease_id, granted_at, sponsored_at)
     SELECT 'sweep-seed:' || i, sha256(convert_to('acct' || i, 'UTF8')), i, gen_random_uuid(),
            now() - make_interval(secs => $2), now() - make_interval(secs => $2)
       FROM generate_series(1, $1::int) AS i`,
    [SWEEP_SEED_ROWS, QUOTA_BACKDATE_SECONDS],
  )
  await pool.query(
    `INSERT INTO x_sessions (session_id, subject, public_key, expires_at)
     SELECT 'sweep-seed:' || i, 'x_seed' || i, '{}'::jsonb, now() - interval '1 hour'
       FROM generate_series(1, $1::int) AS i`,
    [SWEEP_SEED_ROWS],
  )
  await pool.query(
    `INSERT INTO x_oauth_handshakes (state, code_verifier, expires_at)
     SELECT 'sweep-seed:' || i, 'verifier' || i, now() - interval '1 hour'
       FROM generate_series(1, $1::int) AS i`,
    [SWEEP_SEED_ROWS],
  )
}

interface SweepTally {
  passes: number
  claims: number
  quota: number
  failures: string[]
  passMs: number[]
}

/**
 * Every sweep fired together on the ledger pool, as `app.ts` does, repeated for as long as
 * load runs. `intervalMs` dials the pressure far above the deployed ten-minute cadence — the
 * scenarios want interleaving and contention, not a faithful timer.
 */
function startSweepLoop(intervalMs: number): { stop(): Promise<SweepTally> } {
  const tally: SweepTally = { passes: 0, claims: 0, quota: 0, failures: [], passMs: [] }
  let stopped = false
  const track = (label: string, run: Promise<number | void>) =>
    run.catch((err) => {
      tally.failures.push(`${label}: ${err instanceof Error ? err.message : String(err)}`)
      return 0
    })

  const loop = (async () => {
    while (!stopped) {
      const started = performance.now()
      const [claims, quota] = await Promise.all([
        track("domain-claims", load.stores.claim.cleanupExpired()),
        track(
          "sponsorship-quota",
          load.stores.quota.cleanupExpired(load.config.sponsorshipQuotaWindowSeconds),
        ),
        track("sponsorship-settle", load.stores.quota.settleAbandoned()),
        track("x-session", xSessionStore.cleanupExpired()),
      ])
      tally.passes += 1
      tally.claims += typeof claims === "number" ? claims : 0
      tally.quota += typeof quota === "number" ? quota : 0
      tally.passMs.push(performance.now() - started)
      if (!stopped) await sleep(intervalMs)
    }
  })()

  return {
    stop: async () => {
      stopped = true
      await loop
      return tally
    },
  }
}

// ── Reporting ───────────────────────────────────────────────────────────────

const f1 = (n: number): string => n.toFixed(1)

const line = (label: string, text: string): string => `    ${label.padEnd(22)}${text}`

const spread = (xs: number[]): string =>
  xs.length
    ? `n ${xs.length}, p50 ${f1(percentile(xs, 50))}, p99 ${f1(percentile(xs, 99))}, max ${f1(
        Math.max(...xs),
      )}`
    : "no samples"

/** The signals R2 rests on, read off the instrumented ledger pool rather than the wire. */
function attribution(delay: EventLoopDelay): string[] {
  const byLabel = new Map<string, number[]>()
  for (const { label, ms } of [...load.metrics.clientQueries, ...load.metrics.poolQueries]) {
    const seen = byLabel.get(label) ?? []
    seen.push(ms)
    byLabel.set(label, seen)
  }
  const slowest = [...byLabel.entries()]
    .map(([label, xs]) => ({ label, n: xs.length, p99: percentile(xs, 99) }))
    .sort((a, b) => b.p99 - a.p99)
    .slice(0, 5)

  return [
    `  binding-resource signals — server-side only; client latency carries the driver's own CPU`,
    line("ledger connect(), ms", spread(load.metrics.acquireMs)),
    line(
      "pool.waitingCount",
      `max ${Math.max(0, ...load.metrics.waiting)}, mean ${f1(mean(load.metrics.waiting))}, ` +
        `samples ${load.metrics.waiting.length}`,
    ),
    `    slowest statements, p99 ms`,
    ...slowest.map(
      (s) => `      ${f1(s.p99).padStart(7)} ms  x${String(s.n).padStart(5)}  ${s.label}`,
    ),
    line(
      "event-loop delay, ms",
      `mean ${f1(delay.meanMs)}, p99 ${f1(delay.p99Ms)}, max ${f1(delay.maxMs)}`,
    ),
    `    Floored by the histogram's 10 ms resolution. An elevated reading disqualifies the run`,
    `    from attribution rather than being corrected for.`,
  ]
}

const log = (lines: string[]): void => console.log(["", ...lines, ""].join("\n"))

// ── Scenarios ───────────────────────────────────────────────────────────────

describe("onboarding under concurrency", () => {
  it("Case A — a ledger pool held from the start refuses the sponsor at the gate, before any slot exists", async () => {
    const [device] = await mintSubjects(1)
    let sponsor!: HttpResult
    let waitedMs = 0
    let logged: string[] = []

    await withServer(load.app, async (base) => {
      const op = await prepareOp(base, device)
      const send = await sponsorRequest(base, device, op)
      const hold = await holdLedgerPool()
      const errors = captureErrors()
      try {
        const started = performance.now()
        sponsor = await send()
        waitedMs = performance.now() - started
      } finally {
        logged = [...errors.lines]
        errors.restore()
        await hold.release()
      }
    })

    const rows = await quotaRows()

    log([
      `=== Case A — ledger pool exhausted before the request arrives ===`,
      ``,
      line("status", `${sponsor.status} ${JSON.stringify(sponsor.body)}`),
      line("waited, ms", f1(waitedMs)),
      line("quota rows", String(rows.length)),
      line("logged errors", String(logged.length)),
      ...logged.map((l) => `      ${l}`),
      ``,
      `  The credential gate reads the same pool the ledgers use (AppAttestVerifier -> getByKeyId,`,
      `  then the counter CAS), so the request dies there and never reaches claimSlot. The store's`,
      `  rejected query carries CredentialStoreUnavailable, which the gate answers as 503 + Retry-After`,
      `  rather than the 401 it reserves for a credential that actually failed — so an outage and a`,
      `  forgery are separable both on the wire and in the logs.`,
      `  The wait is the pool's ${ACQUIRE_TIMEOUT_MS} ms acquisition timeout, spent inside the gate.`,
    ])

    expect(sponsor.status).toBe(503)
    expect(sponsor.body.error).toBe("credential store unavailable")
    expect(Number(sponsor.headers.get("retry-after"))).toBeGreaterThan(0)
    // Nothing was claimed, so nothing is owed back — the failure is entirely ahead of the ledger.
    expect(rows).toHaveLength(0)
    expect(limiterRefusals.count).toBe(0)
  })

  it("Case B — a pool saturated after claimSlot answers 200 and the settle still lands", async () => {
    const [device] = await mintSubjects(1)
    let sponsor!: HttpResult
    let settleLines: string[] = []
    let heldMs = 0

    await withServer(load.app, async (base) => {
      const op = await prepareOp(base, device)
      const send = await sponsorRequest(base, device, op)

      const block = stub.blockSponsor()
      const inflight = send()
      await block.reached

      // claimSlot released its dedicated client in a `finally` before service.sponsor was awaited,
      // so taking the whole pool here cannot deadlock the request that is holding the slot.
      const hold = await holdLedgerPool()
      const errors = captureErrors()
      try {
        const started = performance.now()
        block.release()
        sponsor = await inflight
        while (performance.now() - started < POOL_HOLD_MS) await sleep(50)
        heldMs = performance.now() - started
      } finally {
        settleLines = [...errors.lines]
        errors.restore()
        await hold.release()
      }
      // The retry is parked on the pool; once it frees, its write lands. Draining waits for exactly
      // that and no longer — the row still has to be settled well inside the window.
      await load.settleRetry.drain()
    })

    const rows = await quotaRows()
    const row = rows[0]
    const stranded = row !== undefined && row.sponsored_at === null
    const settleAgeMs =
      row && row.sponsored_at
        ? row.sponsored_at.getTime() - row.granted_at.getTime()
        : Date.now() - (row?.granted_at.getTime() ?? Date.now())

    log([
      `=== Case B — ledger pool saturated between claimSlot and markSponsored ===`,
      ``,
      line("sponsor status", String(sponsor.status)),
      line("pool held, ms", f1(heldMs)),
      line("quota rows", String(rows.length)),
      line("sponsored_at", row?.sponsored_at ? row.sponsored_at.toISOString() : "NULL"),
      line(
        stranded ? "unsettled age, ms" : "granted -> sponsored, ms",
        `${f1(settleAgeMs)} (settle window ${SETTLE_WINDOW_MS})`,
      ),
      line("reported settle failures", String(settleLines.length)),
      ...settleLines.map((l) => `      ${l}`),
      ``,
      `  The sponsorship succeeded and the client was told so, off an inline attempt that gave up`,
      `  inside its own deadline rather than holding the response for the ${ACQUIRE_TIMEOUT_MS} ms acquisition it`,
      `  was waiting on. Recording it is the background retry's job: the pool stayed held for`,
      `  ${f1(POOL_HOLD_MS)} ms in total, so the retry's first attempt spent its wait queued on the pool and`,
      `  acquired the moment it freed — inside the acquisition timeout, without burning an attempt.`,
      ...(stranded
        ? [
            `  UNSETTLED. The wire says 200; the ledger says sponsored_at IS NULL. That row is now`,
            `  un-deletable and, once the retention pass stamps it, un-re-ownable — but the retry was`,
            `  supposed to record it here, so this is a regression rather than a survivable state.`,
          ]
        : [
            `  SETTLED. The retry outlived the saturation and the spend is counted, so no slot is left`,
            `  ambiguous and none of it depends on the terminalizing sweep.`,
          ]),
    ])

    expect(sponsor.status).toBe(200)
    expect(rows).toHaveLength(1)
    expect(limiterRefusals.count).toBe(0)
    // Hard: an unsettled row whose spend already happened is exactly the over-admission the ledger
    // exists to prevent — and it must be recorded well inside the window, not merely eventually.
    expect(row.sponsored_at).not.toBeNull()
    expect(settleAgeMs).toBeLessThan(SETTLE_WINDOW_MS)
  })

  it("refuses a second attempt on an unsettled slot with the typed 503, driven sequentially", async () => {
    const [device] = await mintSubjects(1)
    let first!: HttpResult
    let second!: HttpResult

    await withServer(load.app, async (base) => {
      const op = await prepareOp(base, device)
      const sendFirst = await sponsorRequest(base, device, op)

      const block = stub.blockSponsor()
      const inflight = sendFirst()
      await block.reached

      // The same slot: same subject, same sender, same nonce. A fresh assertion is required
      // anyway — the gate's counter CAS refuses a signCount already consumed.
      const sendSecond = await sponsorRequest(base, device, op)
      second = await sendSecond()

      block.release()
      first = await inflight
    })

    log([
      `=== Sequential same-slot attempt while the first is unsettled ===`,
      ``,
      line("first", String(first.status)),
      line("second", `${second.status} ${JSON.stringify(second.body)}`),
      ``,
      `  Driven sequentially on purpose. Concurrent same-subject requests cannot reliably reach this`,
      `  branch: the replay counter is CAS-advanced in the gate first and accepts any strictly-greater`,
      `  value, so which of a concurrent pair survives the gate is timing-dependent. What this pins is`,
      `  the ledger's inflight refusal, not credential concurrency.`,
    ])

    expect(first.status).toBe(200)
    expect(second.status).toBe(503)
    expect(second.body).toMatchObject({ reason: "sponsorship_inflight" })
    expect(Number(second.headers.get("retry-after"))).toBeGreaterThan(0)
    expect(limiterRefusals.count).toBe(0)
  })

  it("R1b — concurrent distinct-subject onboardings hold every cross-store invariant under a sweep", async () => {
    const devices = await mintSubjects(RACE_N * RACE_COHORTS)
    await seedSweepBacklog()
    // Seeding is a bulk insert on the same pool; attribution reads the measured pass only.
    load.metrics.reset()

    const errors = captureErrors()
    const eventLoop = startEventLoopMonitor()
    const sweeping = startSweepLoop(SWEEP_BACKGROUND_MS)
    const results: OnboardResult[] = []

    await withServer(load.app, async (base) => {
      for (let cohort = 0; cohort < RACE_COHORTS; cohort++) {
        const batch = devices.slice(cohort * RACE_N, (cohort + 1) * RACE_N)
        results.push(...(await Promise.all(batch.map((device) => onboard(base, device)))))
      }
    })

    const sweeps = await sweeping.stop()
    const delay = eventLoop.stop()
    errors.restore()

    const statuses = results.flatMap((r) => [
      r.register.status,
      r.sign?.status ?? 0,
      r.sponsor?.status ?? 0,
      r.bundle?.status ?? 0,
    ])
    const admitted = results.filter((r) => r.sponsor?.status === 200).length
    const rows = await quotaRows()
    const unsettled = rows.filter((r) => r.sponsored_at === null)
    const inWindow = await inWindowQuotaCount()
    const controlSurvivors = await load.ledgerPool.query(
      `SELECT COUNT(*)::int AS n FROM domain_claims WHERE key_id LIKE 'sweep-control:%'`,
    )
    // Each /domain/sign is one reserve; an extra insert means a reserve found its conflicting row
    // swept between the ON CONFLICT probe and the lock, and retried on a fresh connection.
    const reserveInserts = load.metrics.clientQueries.filter((q) =>
      q.label.includes("INSERT INTO domain_claims"),
    ).length

    log([
      `=== R1b — ${RACE_N} concurrent distinct subjects x ${RACE_COHORTS} cohorts, sweeps running underneath ===`,
      ``,
      line("onboardings", String(results.length)),
      line("admitted sponsors", String(admitted)),
      line("in-window quota rows", String(inWindow)),
      line("unsettled rows", String(unsettled.length)),
      line("distinct statuses", [...new Set(statuses)].sort((a, b) => a - b).join(", ")),
      line("PK violations", String(pkViolations(errors.lines).length)),
      line("limiter 429s", String(limiterRefusals.count)),
      line(
        "claim SWEPT retries",
        `${reserveInserts - results.length} (${reserveInserts} inserts for ${
          results.length
        } reserves)`,
      ),
      line(
        "sweep passes",
        `${sweeps.passes}, deleted ${sweeps.claims} claims / ${sweeps.quota} quota, ` +
          `${sweeps.failures.length} failures`,
      ),
      line("two-clock control", `${controlSurvivors.rows[0].n} of ${SWEEP_CONTROL_ROWS} survived`),
      line("logged errors", String(errors.lines.length)),
      ...errors.lines.slice(0, 5).map((l) => `      ${l}`),
      ``,
      ...attribution(delay),
    ])

    // Every cross-store seam, asserted rather than measured. A breach here is state corruption or
    // admitted spend, not a slow test.
    for (const result of results) {
      expect(result.register.status).toBe(201)
      expect(result.sign?.status).toBe(200)
      expect(result.sponsor?.status).toBe(200)
      expect(result.bundle?.status).toBe(200)
    }
    expect(statuses.filter((s) => s === 401)).toHaveLength(0)
    expect(unsettled).toHaveLength(0)
    expect(inWindow).toBe(admitted)
    expect(pkViolations(errors.lines)).toEqual([])
    expect(limiterRefusals.count).toBe(0)
    // A row whose chain deadline lapsed but whose wall clock has not is never swept.
    expect(controlSurvivors.rows[0].n).toBe(SWEEP_CONTROL_ROWS)
  })

  it("sweep contention — three concurrent sweeps over a seeded backlog, against a quiet baseline", async () => {
    const devices = await mintSubjects(CONTENTION_BATCH * 2)
    const sponsorMs = (results: OnboardResult[]): number[] =>
      results.map((r) => r.steps.find((s) => s.step === "paymaster/sponsor")!.ms)

    let quiet: number[] = []
    let busy: number[] = []
    let sweeps!: SweepTally
    let before = { sessions: 0, handshakes: 0 }
    let after = { sessions: 0, handshakes: 0 }
    let delay!: EventLoopDelay

    await withServer(load.app, async (base) => {
      const baseline = await Promise.all(
        devices.slice(0, CONTENTION_BATCH).map((device) => onboard(base, device)),
      )
      expect(baseline.every((r) => r.bundle?.status === 200)).toBe(true)
      quiet = sponsorMs(baseline)

      await seedSweepBacklog()
      before = {
        sessions: await tableCount("x_sessions"),
        handshakes: await tableCount("x_oauth_handshakes"),
      }
      load.metrics.reset()

      const eventLoop = startEventLoopMonitor()
      const sweeping = startSweepLoop(SWEEP_CONTENTION_MS)
      const contended = await Promise.all(
        devices.slice(CONTENTION_BATCH).map((device) => onboard(base, device)),
      )
      sweeps = await sweeping.stop()
      delay = eventLoop.stop()
      expect(contended.every((r) => r.bundle?.status === 200)).toBe(true)
      busy = sponsorMs(contended)

      after = {
        sessions: await tableCount("x_sessions"),
        handshakes: await tableCount("x_oauth_handshakes"),
      }
    })

    const p99 = (xs: number[]) => percentile(xs, 99)

    log([
      `=== Sweep contention — ${SWEEP_SEED_ROWS} back-dated rows per table, every sweep concurrent ===`,
      ``,
      line("quiet sponsor, ms", spread(quiet)),
      line("contended sponsor, ms", spread(busy)),
      line(
        "p99 delta",
        `${f1(p99(busy) - p99(quiet))} ms (${f1(
          (p99(busy) / Math.max(p99(quiet), 0.001) - 1) * 100,
        )}%)`,
      ),
      ``,
      line("sweep passes", String(sweeps.passes)),
      line("pass duration, ms", spread(sweeps.passMs)),
      line("domain_claims", `${sweeps.claims} deleted (return value)`),
      line("sponsorship_quota", `${sweeps.quota} deleted (return value)`),
      line(
        "x_sessions",
        `${before.sessions} -> ${after.sessions} (sweep returns void, so counted)`,
      ),
      line("x_oauth_handshakes", `${before.handshakes} -> ${after.handshakes}`),
      line("sweep failures", String(sweeps.failures.length)),
      ...sweeps.failures.slice(0, 5).map((l) => `      ${l}`),
      ``,
      `  Client-observed sponsor latency, so the delta is the only part worth reading — both columns`,
      `  carry the driver's own CPU and neither carries any upstream network.`,
      ``,
      ...attribution(delay),
    ])

    // A sweep that deletes nothing guarantees "no effect" and would be recorded as a false
    // all-clear, so non-zero deletion is a precondition of the comparison above.
    expect(sweeps.claims).toBeGreaterThan(0)
    expect(sweeps.quota).toBeGreaterThan(0)
    expect(after.sessions).toBeLessThan(before.sessions)
    expect(after.handshakes).toBeLessThan(before.handshakes)
    expect(limiterRefusals.count).toBe(0)
  })
})
