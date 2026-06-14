/**
 * Manifest-roll machinery — unit tests.
 *
 * Covers the pure pieces the relayer's roll watcher composes (app.ts wires
 * them; the wiring itself is exercised operationally):
 *   - resolveOxideProfileOverride: env-pair both-or-neither rule
 *   - classifyTupleChange: reconnect vs redeploy vs none against the BOOT
 *     baseline
 *   - JobQueue.drain: queued non-running jobs become terminal `failed` in the
 *     PERSISTENT store (so recoverIncompleteJobs can't resume them against a
 *     new environment), the running job finishes, late slot-grabs never start
 *   - JobQueue onJobFailure hook: fires on job failure (the relayer wires it
 *     to a single-flight manifest refresh)
 */

import { describe, it, expect, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  classifyTupleChange,
  resolveOxideProfileOverride,
} from "../../src/tee/manifestRoll.js"
import { JobQueue, type Job } from "../../src/JobQueue.js"
import type { IRelayerStore } from "../../src/db/IRelayerStore.js"

const makeTuple = (overrides: Partial<OxideEnvTuple> = {}): OxideEnvTuple => ({
  version: "v4",
  gitSha: "abc",
  timestamp: "2026-06-01T00:00:00.000Z",
  portal: "0xd0f9d0c24acd6374a654c61cb2662e6250cdb4f1",
  token: "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b",
  l2Token: "0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517",
  enclaveUrl: "http://10.0.0.1:8080/rpc",
  pcr0: "f00",
  rollupVersion: "1",
  ...overrides,
})

describe("resolveOxideProfileOverride", () => {
  it("returns undefined when neither var is set (constant default applies)", () => {
    expect(resolveOxideProfileOverride({})).toBeUndefined()
  })

  it("builds the profile when both are set", () => {
    expect(
      resolveOxideProfileOverride({
        OXIDE_ENV_REGISTRY_URL: "https://x/staging.json",
        OXIDE_VERSION: "v4",
      }),
    ).toEqual({ manifestUrl: "https://x/staging.json", version: "v4" })
  })

  it("throws when exactly one of the pair is set (both-or-neither)", () => {
    expect(() => resolveOxideProfileOverride({ OXIDE_ENV_REGISTRY_URL: "https://x/s.json" })).toThrow(
      /must be set together/,
    )
    expect(() => resolveOxideProfileOverride({ OXIDE_VERSION: "v4" })).toThrow(
      /must be set together/,
    )
  })
})

describe("classifyTupleChange", () => {
  const boot = makeTuple()

  it("none when nothing relevant changed", () => {
    expect(classifyTupleChange(boot, makeTuple({ gitSha: "different", timestamp: "2026-06-02T00:00:00.000Z" }))).toBe(
      "none",
    )
  })

  it("reconnect on enclaveUrl-only change", () => {
    expect(classifyTupleChange(boot, makeTuple({ enclaveUrl: "http://10.0.0.2:8080/rpc" }))).toBe(
      "reconnect",
    )
  })

  it("reconnect on pcr0-only change (enclave redeployed behind the same IP)", () => {
    expect(classifyTupleChange(boot, makeTuple({ pcr0: "bar" }))).toBe("reconnect")
  })

  it("redeploy on portal change — even when the enclave URL also changed", () => {
    expect(
      classifyTupleChange(
        boot,
        makeTuple({
          portal: "0x1111111111111111111111111111111111111111",
          enclaveUrl: "http://10.0.0.9:8080/rpc",
        }),
      ),
    ).toBe("redeploy")
  })

  it("redeploy on l2Token change", () => {
    expect(
      classifyTupleChange(
        boot,
        makeTuple({
          l2Token: "0x2222222222222222222222222222222222222222222222222222222222222222",
        }),
      ),
    ).toBe("redeploy")
  })
})

// ── JobQueue drain ──────────────────────────────────────────────────────────

function makeStore() {
  const updates: Array<{ id: string; patch: Record<string, unknown> }> = []
  const store = {
    updateJob: vi.fn(async (id: string, patch: Record<string, unknown>) => {
      updates.push({ id, patch })
    }),
  } as unknown as IRelayerStore
  return { store, updates }
}

function makeJob(id: string): Job {
  return {
    id,
    type: "sweep",
    status: "pending",
    params: {} as any,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
}

const tick = () => new Promise<void>((r) => setTimeout(r, 25))

describe("JobQueue drain", () => {
  it("marks queued non-running jobs failed in the STORE and lets the running job finish", async () => {
    const { store, updates } = makeStore()
    const queue = new JobQueue(1, store) // concurrency 1 → second job stays queued

    let releaseFirst!: () => void
    const firstDone = new Promise<void>((r) => (releaseFirst = r))
    let firstFinished = false

    queue.addJob(makeJob("running-1"))
    queue.enqueue("running-1", async () => {
      await firstDone
      firstFinished = true
      return "ok"
    })
    await tick() // let it grab the worker slot

    queue.addJob(makeJob("queued-2"))
    queue.enqueue("queued-2", async () => "never runs")

    await queue.drain("environment redeployed")

    // The queued job is terminal in the persistent store — recoverIncompleteJobs
    // only resumes pending/running rows, so this can't resurrect post-restart.
    expect(updates).toContainEqual({
      id: "queued-2",
      patch: { status: "failed", error: "environment redeployed" },
    })
    expect(queue.getJob("queued-2")?.status).toBe("failed")

    // The running job was not interrupted and completes normally.
    expect(queue.runningCount).toBe(1)
    releaseFirst()
    await tick()
    expect(firstFinished).toBe(true)
    expect(queue.getJob("running-1")?.status).toBe("done")
  })

  it("a job waiting for a slot when drain lands never starts", async () => {
    const { store } = makeStore()
    const queue = new JobQueue(1, store)

    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    queue.addJob(makeJob("a"))
    queue.enqueue("a", async () => gate)
    await tick()

    let bRan = false
    queue.addJob(makeJob("b"))
    queue.enqueue("b", async () => {
      bRan = true
    })

    await queue.drain("redeploy")
    release()
    await tick()
    await tick()

    expect(bRan).toBe(false)
    expect(queue.getJob("b")?.status).toBe("failed")
  })

  it("fires onJobFailure when a job fails (relayer wires this to manifest refresh)", async () => {
    const { store } = makeStore()
    const onJobFailure = vi.fn()
    const queue = new JobQueue(1, store, { onJobFailure })

    queue.addJob(makeJob("boom"))
    queue.enqueue("boom", async () => {
      throw new Error("TEE signer rejected")
    })
    await tick()

    expect(onJobFailure).toHaveBeenCalledTimes(1)
    expect(onJobFailure).toHaveBeenCalledWith(
      expect.objectContaining({ id: "boom", status: "failed" }),
      expect.any(Error),
    )
  })

  it("does not fire onJobFailure for successful jobs", async () => {
    const { store } = makeStore()
    const onJobFailure = vi.fn()
    const queue = new JobQueue(1, store, { onJobFailure })

    queue.addJob(makeJob("fine"))
    queue.enqueue("fine", async () => "ok")
    await tick()

    expect(queue.getJob("fine")?.status).toBe("done")
    expect(onJobFailure).not.toHaveBeenCalled()
  })
})
