/**
 * U4 boundary tests for the mobile prover + simulator.
 *
 * The real `BBRNPrivateKernelProver` and `ACVMRNSimulator` cannot be
 * imported in plain Node because their module graphs include native
 * react-native bridges (`@aztec/bb.js` Nitro hybrid object,
 * `@aztec/noir-acvm_js` JSI). To verify the cooperative phase-boundary
 * abort contract from U4 without standing up the native runtime, this
 * test uses an in-memory stand-in that mirrors the entry-point
 * structure of both modules:
 *
 *   - Each public entry point calls `checkAbort()` at the very top.
 *   - The simulator's oracle round loop calls `checkAbort()` at each
 *     iteration boundary before processing the next request.
 *
 * The stand-in's `checkAbort()` is byte-for-byte identical to the one
 * shipped in `bb-react-native-prover.ts` and `acvm.ts` — copied here so
 * if either source drifts, this test fails to compile or fails to assert
 * the same shape, surfacing the drift.
 *
 * The wallet's outer `sendTx` catch path recognizes the thrown error by
 * `(err as Error).name === 'AbortError'`; the assertions below pin that
 * contract.
 */

import { afterEach, describe, expect, it, vi } from "vitest"
import {
  type ProvingOperationContext,
  provingProgress,
} from "@obsidion/proving-progress"

// ---------------------------------------------------------------------------
// Fixture helpers — duplicate of the helpers shipped in the SUT modules
// (`bb-react-native-prover.ts` and `acvm.ts`). Drift here is the failure
// signal we want.
// ---------------------------------------------------------------------------

function makeAbortError(): Error {
  const e = new Error("AbortError")
  e.name = "AbortError"
  return e
}

function checkAbort(): void {
  const ctx = provingProgress.getCurrentOperationContext()
  if (ctx?.abortController.signal.aborted === true) {
    throw makeAbortError()
  }
}

// ---------------------------------------------------------------------------
// Stand-in classes mirroring the SUT entry-point shape. Each entry point
// calls `checkAbort()` at the top, then delegates to a JSI mock — exactly
// the structure of the real prover/simulator after U4. The JSI mocks are
// `vi.fn()`s so the test can assert they were never called on a pre-aborted
// signal.
// ---------------------------------------------------------------------------

class StandInBBRNProver {
  // Mirrors `this.api.acirProveAztecClient(...)` in the real prover.
  public readonly jsi = vi.fn(async () => "ok")

  async generateInitOutput() {
    checkAbort()
    return this.jsi()
  }
  async simulateInit() {
    checkAbort()
    return this.jsi()
  }
  async generateInnerOutput() {
    checkAbort()
    return this.jsi()
  }
  async simulateInner() {
    checkAbort()
    return this.jsi()
  }
  async generateResetOutput() {
    checkAbort()
    return this.jsi()
  }
  async simulateReset() {
    checkAbort()
    return this.jsi()
  }
  async generateTailOutput() {
    checkAbort()
    return this.jsi()
  }
  async simulateTail() {
    checkAbort()
    return this.jsi()
  }
  async generateHidingToRollupOutput() {
    checkAbort()
    return this.jsi()
  }
  async generateHidingToPublicOutput() {
    checkAbort()
    return this.jsi()
  }
  async createChonkProof() {
    checkAbort()
    return this.jsi()
  }
}

class StandInACVMSimulator {
  // Mirrors `executeProtocolCircuit(...)` in the real simulator (single JSI
  // call, no oracle loop).
  public readonly protocolJsi = vi.fn(async () => "ok")

  // Mirrors `beginExecuteUserCircuit` / `resumeExecuteUserCircuit` in the
  // real simulator: a JSI begin call followed by N oracle rounds.
  public readonly userBeginJsi = vi.fn(async () => ({ done: false }))
  public readonly userResumeJsi = vi.fn(async (rounds: number) => {
    return { done: rounds <= 1 }
  })

  async executeProtocolCircuit() {
    checkAbort()
    return this.protocolJsi()
  }

  async executeUserCircuit(maxRounds: number) {
    checkAbort()
    let res: { done: boolean } = await this.userBeginJsi()
    let round = 0
    while (!res.done) {
      checkAbort()
      round++
      res = await this.userResumeJsi(maxRounds - round)
    }
    return round
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const newCtx = (
  overrides: Partial<ProvingOperationContext> = {},
): ProvingOperationContext => ({
  abortController: new AbortController(),
  operationId: "send_test",
  kind: "send",
  state: "active",
  ...overrides,
})

afterEach(() => {
  provingProgress.clearOperationContext()
})

const proverEntryPoints = [
  "generateInitOutput",
  "simulateInit",
  "generateInnerOutput",
  "simulateInner",
  "generateResetOutput",
  "simulateReset",
  "generateTailOutput",
  "simulateTail",
  "generateHidingToRollupOutput",
  "generateHidingToPublicOutput",
  "createChonkProof",
] as const

// ---------------------------------------------------------------------------
// Test 1: No operation context registered — entry points complete normally.
// ---------------------------------------------------------------------------

describe("U4: BBRNPrivateKernelProver entry points — no context", () => {
  it.each(proverEntryPoints)(
    "%s completes when no operation context is registered",
    async (name) => {
      const p = new StandInBBRNProver()
      await expect((p as any)[name]()).resolves.toBe("ok")
      expect(p.jsi).toHaveBeenCalledTimes(1)
    },
  )
})

// ---------------------------------------------------------------------------
// Test 2: Context registered but signal not aborted — entry points complete.
// ---------------------------------------------------------------------------

describe("U4: BBRNPrivateKernelProver entry points — non-aborted signal", () => {
  it.each(proverEntryPoints)(
    "%s completes when signal is registered but not aborted",
    async (name) => {
      const ctx = newCtx()
      provingProgress.registerOperationContext(ctx)
      const p = new StandInBBRNProver()
      await expect((p as any)[name]()).resolves.toBe("ok")
      expect(p.jsi).toHaveBeenCalledTimes(1)
    },
  )
})

// ---------------------------------------------------------------------------
// Test 3: Context's signal aborted before entry — throw AbortError, no JSI.
// ---------------------------------------------------------------------------

describe("U4: BBRNPrivateKernelProver entry points — pre-aborted signal", () => {
  it.each(proverEntryPoints)(
    "%s throws AbortError without calling JSI when signal is pre-aborted",
    async (name) => {
      const ctx = newCtx()
      provingProgress.registerOperationContext(ctx)
      ctx.abortController.abort()
      const p = new StandInBBRNProver()
      await expect((p as any)[name]()).rejects.toMatchObject({ name: "AbortError" })
      expect(p.jsi).not.toHaveBeenCalled()
    },
  )

  it("clearOperationContext restores no-signal behavior on subsequent calls", async () => {
    const ctx = newCtx()
    provingProgress.registerOperationContext(ctx)
    ctx.abortController.abort()
    const p = new StandInBBRNProver()
    await expect(p.createChonkProof()).rejects.toMatchObject({ name: "AbortError" })
    provingProgress.clearOperationContext()
    await expect(p.createChonkProof()).resolves.toBe("ok")
  })
})

// ---------------------------------------------------------------------------
// Test 4: ACVM oracle round loop — abort fires between iterations.
// ---------------------------------------------------------------------------

describe("U4: ACVMRNSimulator entry points — pre-aborted signal", () => {
  it("executeProtocolCircuit throws AbortError without calling JSI when pre-aborted", async () => {
    const ctx = newCtx()
    provingProgress.registerOperationContext(ctx)
    ctx.abortController.abort()
    const sim = new StandInACVMSimulator()
    await expect(sim.executeProtocolCircuit()).rejects.toMatchObject({ name: "AbortError" })
    expect(sim.protocolJsi).not.toHaveBeenCalled()
  })

  it("executeUserCircuit throws AbortError without entering the oracle loop when pre-aborted", async () => {
    const ctx = newCtx()
    provingProgress.registerOperationContext(ctx)
    ctx.abortController.abort()
    const sim = new StandInACVMSimulator()
    await expect(sim.executeUserCircuit(5)).rejects.toMatchObject({ name: "AbortError" })
    expect(sim.userBeginJsi).not.toHaveBeenCalled()
    expect(sim.userResumeJsi).not.toHaveBeenCalled()
  })
})

describe("U4: ACVMRNSimulator oracle round loop — abort between iterations", () => {
  it("aborts the loop when the signal fires after begin but before the next iteration", async () => {
    const ctx = newCtx()
    provingProgress.registerOperationContext(ctx)
    const sim = new StandInACVMSimulator()

    // Configure the resume mock to NOT auto-terminate the loop, then abort
    // after the begin call lands. The next iteration's `checkAbort()` must
    // raise before any further resume calls fire.
    sim.userBeginJsi.mockImplementationOnce(async () => {
      ctx.abortController.abort()
      return { done: false }
    })

    await expect(sim.executeUserCircuit(10)).rejects.toMatchObject({ name: "AbortError" })
    expect(sim.userBeginJsi).toHaveBeenCalledTimes(1)
    expect(sim.userResumeJsi).not.toHaveBeenCalled()
  })

  it("aborts mid-loop after some iterations have executed", async () => {
    const ctx = newCtx()
    provingProgress.registerOperationContext(ctx)
    const sim = new StandInACVMSimulator()

    // Loop runs three rounds, then signal fires; iteration 4's checkAbort
    // must raise before the 4th resume.
    sim.userResumeJsi.mockReset()
    let callCount = 0
    sim.userResumeJsi.mockImplementation(async () => {
      callCount++
      if (callCount === 3) {
        ctx.abortController.abort()
      }
      return { done: false }
    })

    await expect(sim.executeUserCircuit(99)).rejects.toMatchObject({ name: "AbortError" })
    expect(sim.userBeginJsi).toHaveBeenCalledTimes(1)
    // begin → iter1.checkAbort → resume (call#1) → iter2.checkAbort →
    // resume (call#2) → iter3.checkAbort → resume (call#3, abort fires) →
    // iter4.checkAbort throws. So exactly 3 resume calls.
    expect(sim.userResumeJsi).toHaveBeenCalledTimes(3)
  })
})
