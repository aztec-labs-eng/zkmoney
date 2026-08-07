/**
 * Self-checks on the harness itself. Every later load scenario reads only as far as these hold:
 * a green onboarding through the real gate, no limiter interference, no reachable live endpoint,
 * and distinct subjects.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { loadConfig } from "../../src/config.js"
import { ASSERTION_HEADER } from "../../src/gating/appAttestCredential.js"
import { ONBOARDING_GATED_MAX } from "../../src/gating/rateLimiting.js"
import { DOMAIN_SIGN_PREIMAGE } from "../../src/services/domain/router.js"
import { assertSensitiveEnvIntact } from "./envGuard.setup.js"
import {
  type LoadApp,
  type LoadDevice,
  type PimlicoStub,
  buildLoadApp,
  forwardedFor,
  limiterRefusals,
  mintAssertion,
  mintSubjects,
  onboard,
  postJson,
  resetLoadState,
  startEventLoopMonitor,
  stubPimlicoServer,
  withServer,
} from "./harness.js"

let stub: PimlicoStub
let load: LoadApp

beforeAll(async () => {
  stub = await stubPimlicoServer()
  load = await buildLoadApp(stub)
})

afterAll(async () => {
  await load?.shutdown()
  await stub?.close()
})

beforeEach(async () => {
  // Limiter counts live in Postgres and carry across files, so "zero 429s" would otherwise
  // inherit budget spent by whatever ran before.
  await resetLoadState(load)
  stub.reset()
})

async function quotaRows(): Promise<{ subject: string; sponsored_at: Date | null }[]> {
  const result = await load.ledgerPool.query(`SELECT subject, sponsored_at FROM sponsorship_quota`)
  return result.rows as { subject: string; sponsored_at: Date | null }[]
}

describe("load harness foundation", () => {
  it("drives one onboarding to sponsored-and-bundled with the gate on, and records the quota slot", async () => {
    const [device] = await mintSubjects(1)
    const eventLoop = startEventLoopMonitor()

    await withServer(load.app, async (base) => {
      const result = await onboard(base, device)
      expect(result.register.status).toBe(201)
      expect(result.sign?.status).toBe(200)
      expect(result.sponsor?.status).toBe(200)
      expect(result.bundle?.status).toBe(200)
      expect(result.bundle?.body.userOpHash).toMatch(/^0x[0-9a-f]{64}$/)
      // Three gated calls, each timed, plus the open registration.
      expect(result.steps.map((s) => s.step)).toEqual([
        "attest/key",
        "domain/sign",
        "paymaster/sponsor",
        "bundler/bundle",
      ])
      expect(result.mintMs).toBeGreaterThan(0)
    })

    // A row keyed on the gate-verified subject. Test mode stamps none, so it could never produce
    // this — its quota and subject limiter are both inert.
    const rows = await quotaRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].subject).toBe(`app-attest:${device.keyId}`)
    expect(rows[0].sponsored_at).not.toBeNull()

    expect(load.l1Calls.getBlock).toBeGreaterThan(0)
    expect(load.l1Calls.readContract).toBeGreaterThan(0)
    expect(limiterRefusals.count).toBe(0)

    // The instrumentation R2 rests on: the claim reserve and `claimSlot` each take a dedicated
    // client, while `markSponsored` goes straight to the pool.
    expect(load.metrics.acquireMs.length).toBeGreaterThanOrEqual(2)
    expect(load.metrics.clientQueries.some((q) => q.label.includes("pg_advisory_xact_lock"))).toBe(
      true,
    )
    expect(
      load.metrics.poolQueries.some((q) => q.label.includes("INSERT INTO sponsorship_quota")),
    ).toBe(true)
    // The waiting-count sampler is timer-driven, so give it a tick to produce one.
    await new Promise((r) => setTimeout(r, 25))
    expect(load.metrics.waiting.length).toBeGreaterThan(0)
    // The driver shares this event loop, so its delay is the signal that disqualifies a run from
    // binding-resource attribution.
    expect(Number.isFinite(eventLoop.stop().p99Ms)).toBe(true)
  })

  it("routes every Pimlico call to the loopback stub — two per sponsor, one per bundle", async () => {
    const [device] = await mintSubjects(1)

    await withServer(load.app, async (base) => {
      const result = await onboard(base, device)
      expect(result.bundle?.status).toBe(200)
    })

    expect(stub.calls).toEqual({
      pimlico_getUserOperationGasPrice: 1,
      pm_sponsorUserOperation: 1,
      eth_sendUserOperation: 1,
    })
    expect(stub.totalCalls()).toBe(3)
    expect(limiterRefusals.count).toBe(0)
  })

  it("budgets each synthetic viewer separately, and takes no limiter refusal", async () => {
    const [a, b] = await mintSubjects(2)

    await withServer(load.app, async (base) => {
      const spend = (device: LoadDevice) =>
        postJson(
          base,
          "/domain/sign",
          { keyId: device.keyId, nameHash: device.nameHash, userAddress: device.account },
          { "x-forwarded-for": forwardedFor(device) },
        )

      // Credential-less: the limiter runs ahead of the gate, so each of these spends budget and
      // then 401s. Without `trust proxy` both viewers would collapse onto the socket address and
      // share one budget.
      for (let i = 0; i < 3; i++) expect((await spend(a)).status).toBe(401)
      const viewerA = await spend(a)
      expect(viewerA.status).toBe(401)
      expect(Number(viewerA.headers.get("ratelimit-remaining"))).toBe(ONBOARDING_GATED_MAX - 4)

      const viewerB = await spend(b)
      expect(viewerB.status).toBe(401)
      expect(Number(viewerB.headers.get("ratelimit-remaining"))).toBe(ONBOARDING_GATED_MAX - 1)
    })

    expect(limiterRefusals.count).toBe(0)
  })

  it("mints distinct subjects, and refuses a replayed assertion", async () => {
    const devices = await mintSubjects(3)
    expect(new Set(devices.map((d) => d.keyId)).size).toBe(3)
    expect(new Set(devices.map((d) => d.viewerIp)).size).toBe(3)

    const device = devices[0]
    await withServer(load.app, async (base) => {
      const xff = { "x-forwarded-for": forwardedFor(device) }
      expect(
        (
          await postJson(
            base,
            "/attest/key",
            { keyId: device.keyId, attestation: device.attestation },
            xff,
          )
        ).status,
      ).toBe(201)

      const assertion = await mintAssertion(
        device,
        DOMAIN_SIGN_PREIMAGE(device.nameHash, device.account),
      )
      const body = {
        keyId: device.keyId,
        nameHash: device.nameHash,
        userAddress: device.account,
      }
      const headers = { ...xff, [ASSERTION_HEADER]: assertion }
      expect((await postJson(base, "/domain/sign", body, headers)).status).toBe(200)
      // The same assertion verbatim: the gate's counter CAS refuses a signCount already consumed.
      expect((await postJson(base, "/domain/sign", body, headers)).status).toBe(401)
    })

    expect(limiterRefusals.count).toBe(0)
  })

  it("keeps the sensitive env names on their sentinels and never calls loadConfig", () => {
    expect((loadConfig as { isLoadHarnessTrap?: boolean }).isLoadHarnessTrap).toBe(true)
    assertSensitiveEnvIntact()
  })
})
