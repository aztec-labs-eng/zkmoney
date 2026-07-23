// @vitest-environment jsdom
/**
 * useLazyPrepare — the shared lazy-start / speculative-confirm-gate
 * orchestration for SEND and WITHDRAW. Covers: arm→confirm (gate resolves),
 * arm→dismiss (gate rejects + teardownRow), single-flight dedupe (same-fp no-op,
 * stale-fp re-arm), confirmed-safe teardown, TTL expiry, eager fallback + drain
 * guard, awaitingGate threading, settleConfirmed, teardown ordering, the
 * runPrepare registration cycle (KTD9), identity-stable handles (KTD8), the
 * post-TTL non-input-churn regression, the phase-conjunct re-arm, and bench
 * logging.
 *
 * Mocks `@obsidion/sdk` (makeAbortError + readTimingBenchFlag) so the heavy SDK
 * doesn't load, and partially mocks `./lazyStart` to spy on `lazyLog` while
 * keeping the real `makeDeferred` / `LAZY_PREPARE_TTL_MS`.
 */

import { createElement, useEffect } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { render, renderHook } from "@testing-library/react"

import {
  routeConfirmDismiss,
  useLazyPrepare,
  type LazyPrepareConfig,
  type RunPrepare,
} from "../../src/hooks/useLazyPrepare"
import {
  LAZY_PREPARE_TTL_MS,
  lazyLog,
  makeDeferred,
  type Deferred,
} from "../../src/hooks/lazyStart"

vi.mock("@obsidion/sdk", () => ({
  makeAbortError: () => Object.assign(new Error("AbortError"), { name: "AbortError" }),
  readTimingBenchFlag: () => false,
}))

vi.mock("../../src/hooks/lazyStart", async (importActual) => {
  const actual = await importActual<typeof import("../../src/hooks/lazyStart")>()
  return { ...actual, lazyLog: vi.fn() }
})

// ---- Harness -------------------------------------------------------------

type Captured = { gate: Deferred<void> | null }

function makeConfig(overrides: Partial<LazyPrepareConfig> = {}) {
  return {
    beginSending: vi.fn(),
    canStartEager: vi.fn(() => true),
    teardownRow: vi.fn(),
    ...overrides,
  }
}

/** Render the hook and register a runner that records the gate it receives. */
function setup(config: ReturnType<typeof makeConfig> = makeConfig()) {
  const captured: Captured = { gate: null }
  const runner = vi.fn<RunPrepare>((gate) => {
    captured.gate = gate
  })
  const view = renderHook((props: LazyPrepareConfig) => useLazyPrepare(props), {
    initialProps: config as LazyPrepareConfig,
  })
  view.result.current.registerRunPrepare(runner)
  return { ...view, config, runner, captured }
}

afterEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
})

// ---- Core lifecycle ------------------------------------------------------

describe("useLazyPrepare — arm / confirm / teardown", () => {
  it("arm then resolveConfirm resolves the live gate and confirms", async () => {
    const { result, runner, captured, config } = setup()
    result.current.armPrepare("a|1|t")
    expect(runner).toHaveBeenCalledTimes(1)
    expect(result.current.getPhase()).toBe("speculative")

    result.current.resolveConfirm()
    expect(result.current.getPhase()).toBe("confirmed")
    expect(config.beginSending).toHaveBeenCalledTimes(1)
    await expect(captured.gate!.promise).resolves.toBeUndefined()
    // No second runner invocation — the speculative run is reused, not restarted.
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it("arm then teardownPrepare rejects the gate (AbortError) and calls teardownRow", async () => {
    const { result, captured, config } = setup()
    result.current.armPrepare("a|1|t")
    result.current.teardownPrepare("dismiss")

    expect(config.teardownRow).toHaveBeenCalledTimes(1)
    expect(config.teardownRow).toHaveBeenCalledWith({ awaitingGate: false })
    expect(result.current.getPhase()).toBeNull()
    await expect(captured.gate!.promise).rejects.toMatchObject({ name: "AbortError" })
  })

  it("threads awaitingGate=true to teardownRow once the runner has parked", () => {
    const { result, config } = setup()
    // Runner that parks on the gate (mirrors startSend/startWithdraw setting the ref).
    result.current.registerRunPrepare(() => {
      result.current.prepareAwaitingGateRef.current = true
    })
    result.current.armPrepare("a|1|t")
    result.current.teardownPrepare("dismiss")
    expect(config.teardownRow).toHaveBeenCalledWith({ awaitingGate: true })
    expect(result.current.prepareAwaitingGateRef.current).toBe(false)
  })
})

// ---- Single-flight dedupe ------------------------------------------------

describe("useLazyPrepare — single-flight", () => {
  it("same-fp arm while speculative is a no-op (no second runner, same gate)", () => {
    const { result, runner, captured } = setup()
    result.current.armPrepare("a|1|t")
    const firstGate = captured.gate
    result.current.armPrepare("a|1|t")
    expect(runner).toHaveBeenCalledTimes(1)
    expect(captured.gate).toBe(firstGate)
  })

  it("stale-fp arm tears down the prior attempt then arms a fresh one", async () => {
    const { result, runner, captured, config } = setup()
    result.current.armPrepare("a|1|t")
    const firstGate = captured.gate!
    result.current.armPrepare("b|2|t")
    // teardownRow ran for the stale attempt; runner ran again for the fresh one.
    expect(config.teardownRow).toHaveBeenCalledTimes(1)
    expect(runner).toHaveBeenCalledTimes(2)
    expect(captured.gate).not.toBe(firstGate)
    await expect(firstGate.promise).rejects.toMatchObject({ name: "AbortError" })
  })

  it("re-arms (not no-op) when the stored fingerprint matches but phase is stale 'confirmed'", () => {
    const { result, runner } = setup()
    result.current.armPrepare("a|1|t")
    result.current.resolveConfirm() // phase → "confirmed", fingerprint still "a|1|t"
    expect(result.current.getPhase()).toBe("confirmed")
    // Same fp, but phase is no longer "speculative" → must re-arm.
    result.current.armPrepare("a|1|t")
    expect(runner).toHaveBeenCalledTimes(2)
    expect(result.current.getPhase()).toBe("speculative")
  })
})

// ---- Confirmed-safe + settle ---------------------------------------------

describe("useLazyPrepare — confirmed-safe teardown + settleConfirmed", () => {
  it("teardownPrepare is a no-op once confirmed (never rejects a confirmed run)", async () => {
    const { result, captured, config } = setup()
    result.current.armPrepare("a|1|t")
    result.current.resolveConfirm()
    result.current.teardownPrepare("dismiss")
    expect(config.teardownRow).not.toHaveBeenCalled()
    await expect(captured.gate!.promise).resolves.toBeUndefined()
  })

  it("teardownPrepare is a no-op when phase is null", () => {
    const { result, config } = setup()
    result.current.teardownPrepare("dismiss")
    expect(config.teardownRow).not.toHaveBeenCalled()
  })

  it("settleConfirmed clears phase/gate/awaiting → next resolveConfirm takes the eager path", () => {
    const { result, runner } = setup()
    result.current.armPrepare("a|1|t")
    result.current.resolveConfirm()
    result.current.settleConfirmed()
    expect(result.current.getPhase()).toBeNull()
    expect(result.current.prepareAwaitingGateRef.current).toBe(false)
    // No live speculative gate now → resolveConfirm runs the eager fallback.
    result.current.resolveConfirm()
    expect(runner).toHaveBeenCalledTimes(2)
    expect(result.current.getPhase()).toBe("confirmed")
  })
})

// ---- Eager fallback ------------------------------------------------------

describe("useLazyPrepare — eager fallback", () => {
  it("resolveConfirm with no live gate + canStartEager true runs an eager (pre-resolved) run", async () => {
    const { result, runner, captured, config } = setup()
    result.current.resolveConfirm()
    expect(runner).toHaveBeenCalledTimes(1)
    expect(config.beginSending).toHaveBeenCalledTimes(1)
    expect(result.current.getPhase()).toBe("confirmed")
    await expect(captured.gate!.promise).resolves.toBeUndefined()
  })

  it("resolveConfirm is a no-op when canStartEager is false (no run, no UI flip)", () => {
    const config = makeConfig({ canStartEager: vi.fn(() => false) })
    const { result, runner } = setup(config)
    result.current.resolveConfirm()
    expect(runner).not.toHaveBeenCalled()
    expect(config.beginSending).not.toHaveBeenCalled()
    expect(result.current.getPhase()).toBeNull()
  })
})

// ---- TTL -----------------------------------------------------------------

describe("useLazyPrepare — TTL", () => {
  it("fires teardownPrepare('ttl') after LAZY_PREPARE_TTL_MS", async () => {
    vi.useFakeTimers()
    const { result, captured, config } = setup()
    result.current.armPrepare("a|1|t")
    expect(config.teardownRow).not.toHaveBeenCalled()
    vi.advanceTimersByTime(LAZY_PREPARE_TTL_MS)
    expect(config.teardownRow).toHaveBeenCalledTimes(1)
    expect(result.current.getPhase()).toBeNull()
    await expect(captured.gate!.promise).rejects.toMatchObject({ name: "AbortError" })
  })

  it("resolveConfirm clears the TTL so it cannot fire after confirm", () => {
    vi.useFakeTimers()
    const { result, config } = setup()
    result.current.armPrepare("a|1|t")
    result.current.resolveConfirm()
    vi.advanceTimersByTime(LAZY_PREPARE_TTL_MS * 2)
    expect(config.teardownRow).not.toHaveBeenCalled()
    expect(result.current.getPhase()).toBe("confirmed")
  })
})

// ---- Ordering / rejection-handling ---------------------------------------

describe("useLazyPrepare — ordering + rejection handling", () => {
  it("teardownRow (incl. its internal order) completes before the gate awaiter resumes", async () => {
    const order: string[] = []
    const config = makeConfig({
      teardownRow: vi.fn(({ awaitingGate }) => {
        // Mirror a flow body's internal order under a synchronous observer.
        order.push("attempt-invalidate")
        if (awaitingGate) order.push("row-cleanup")
        order.push("reentrance-reset")
      }),
    })
    const { result, captured } = setup(config)
    result.current.registerRunPrepare((gate) => {
      captured.gate = gate
      result.current.prepareAwaitingGateRef.current = true
    })
    result.current.armPrepare("a|1|t")
    captured.gate!.promise.catch(() => order.push("awaiter-resumed"))

    result.current.teardownPrepare("dismiss")
    // Synchronous teardownRow body has fully run before the reject's microtask.
    expect(order).toEqual(["attempt-invalidate", "row-cleanup", "reentrance-reset"])
    await Promise.resolve()
    expect(order).toEqual([
      "attempt-invalidate",
      "row-cleanup",
      "reentrance-reset",
      "awaiter-resumed",
    ])
  })

  it("does not surface an unhandled rejection when a gate is torn down before any consumer awaits", async () => {
    const unhandled = vi.fn()
    process.on("unhandledRejection", unhandled)
    try {
      // Runner that never awaits the gate (mirrors a quick dismiss / StrictMode).
      const { result } = setup(makeConfig())
      result.current.registerRunPrepare(() => {})
      result.current.armPrepare("a|1|t")
      result.current.teardownPrepare("dismiss")
      await new Promise((r) => setTimeout(r, 0))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off("unhandledRejection", unhandled)
    }
  })
})

// ---- Registration cycle (KTD9) -------------------------------------------

describe("useLazyPrepare — runPrepare registration (KTD9)", () => {
  it("arm and the eager path both invoke the registered runner; the runner sees the hook's own ref", () => {
    const { result, captured } = setup()
    let seenRef: { current: boolean } | null = null
    result.current.registerRunPrepare((gate) => {
      captured.gate = gate
      seenRef = result.current.prepareAwaitingGateRef
      seenRef.current = true
    })
    result.current.armPrepare("a|1|t")
    // The runner's ref IS the same object the hook routes teardownRow's awaitingGate on.
    expect(seenRef).toBe(result.current.prepareAwaitingGateRef)
    expect(captured.gate).not.toBeNull()
  })

  it("re-registering swaps the runner — the next arm calls the latest", () => {
    const { result } = setup()
    const first = vi.fn<RunPrepare>()
    const second = vi.fn<RunPrepare>()
    result.current.registerRunPrepare(first)
    result.current.armPrepare("a|1|t")
    result.current.teardownPrepare("input-change")
    result.current.registerRunPrepare(second)
    result.current.armPrepare("b|2|t")
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
  })
})

// ---- Identity-stable handles (KTD8) --------------------------------------

describe("useLazyPrepare — identity-stable handles (KTD8)", () => {
  it("handles keep identity across re-renders with fresh config callbacks", () => {
    const { result, rerender } = setup()
    const before = { ...result.current }
    rerender(makeConfig() as LazyPrepareConfig) // fresh closures, as on a balance refresh
    expect(result.current.armPrepare).toBe(before.armPrepare)
    expect(result.current.teardownPrepare).toBe(before.teardownPrepare)
    expect(result.current.resolveConfirm).toBe(before.resolveConfirm)
    expect(result.current.settleConfirmed).toBe(before.settleConfirmed)
    expect(result.current.getPhase).toBe(before.getPhase)
    expect(result.current.registerRunPrepare).toBe(before.registerRunPrepare)
    expect(result.current.prepareAwaitingGateRef).toBe(before.prepareAwaitingGateRef)
  })

  it("calls the latest beginSending even though the handle identity is stable", () => {
    const first = makeConfig()
    const { result, rerender } = setup(first)
    const second = makeConfig()
    rerender(second as LazyPrepareConfig)
    result.current.resolveConfirm() // eager — no live gate
    expect(first.beginSending).not.toHaveBeenCalled()
    expect(second.beginSending).toHaveBeenCalledTimes(1)
  })
})

// ---- Consumer-effect regression (the 2026-06-24-002 shape) ---------------

/**
 * A probe whose effect mirrors a flow's: genuine input (`fp`) + the stable
 * handles in the dep array. `churn` re-renders without changing the effect deps.
 */
function Probe(props: {
  fp: string
  churn?: number
  runner: RunPrepare
  config: LazyPrepareConfig
}) {
  const lazy = useLazyPrepare(props.config)
  lazy.registerRunPrepare(props.runner)
  useEffect(() => {
    lazy.armPrepare(props.fp)
    return () => lazy.teardownPrepare("left-confirm")
  }, [props.fp, lazy.armPrepare, lazy.teardownPrepare])
  return null
}

describe("useLazyPrepare — consumer-effect stability", () => {
  it("a non-input re-render does NOT re-run the arming effect (stable handles)", () => {
    const runner = vi.fn<RunPrepare>()
    const config = makeConfig()
    const { rerender } = render(createElement(Probe, { fp: "a|1|t", churn: 0, runner, config }))
    expect(runner).toHaveBeenCalledTimes(1)
    // Re-render with a churned non-fingerprint value + fresh config closures.
    rerender(createElement(Probe, { fp: "a|1|t", churn: 1, runner, config: makeConfig() }))
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it("post-TTL non-input churn does NOT re-arm (the 2026-06-24-002 regression)", () => {
    vi.useFakeTimers()
    const runner = vi.fn<RunPrepare>()
    const config = makeConfig()
    const { rerender } = render(createElement(Probe, { fp: "a|1|t", churn: 0, runner, config }))
    expect(runner).toHaveBeenCalledTimes(1)
    // TTL fires → phase nulled (but the effect deps are unchanged).
    vi.advanceTimersByTime(LAZY_PREPARE_TTL_MS)
    // Balance-refresh-style churn: new churn value + fresh config closures.
    rerender(createElement(Probe, { fp: "a|1|t", churn: 1, runner, config: makeConfig() }))
    // The effect did not re-run, so no fresh gate / anchor-pin / TTL was taken.
    expect(runner).toHaveBeenCalledTimes(1)
  })
})

// ---- Bench logging (invariant #11) ---------------------------------------

describe("useLazyPrepare — bench logging", () => {
  it("invokes lazyLog on arm / confirm / teardown with the flow label", () => {
    const { result } = setup(makeConfig())
    const log = vi.mocked(lazyLog)
    result.current.armPrepare("a|1|t")
    result.current.teardownPrepare("dismiss")
    result.current.armPrepare("a|1|t")
    result.current.resolveConfirm()
    const messages = log.mock.calls.map((c) => c[0])
    expect(messages).toContain("prepare start fp=a|1|t")
    expect(messages).toContain("teardownPrepare reason=dismiss")
    expect(messages).toContain("confirm (gate opened)")
  })

  it("inserts the logLabel verbatim (WITHDRAW parity)", () => {
    const { result } = setup(makeConfig({ logLabel: "withdraw" }))
    const log = vi.mocked(lazyLog)
    result.current.armPrepare("r|1|BOLD")
    result.current.teardownPrepare("reset")
    const messages = log.mock.calls.map((c) => c[0])
    expect(messages).toContain("prepare start withdraw fp=r|1|BOLD")
    expect(messages).toContain("teardownPrepare withdraw reason=reset")
  })
})

// ---- Dismiss routing -----------------------------------------------------

describe("routeConfirmDismiss", () => {
  it("routes a confirmed-phase dismiss to onConfirmed (avoids orphaning an in-flight send)", () => {
    const onConfirmed = vi.fn()
    const onSpeculative = vi.fn()
    routeConfirmDismiss("confirmed", { onConfirmed, onSpeculative })
    expect(onConfirmed).toHaveBeenCalledTimes(1)
    expect(onSpeculative).not.toHaveBeenCalled()
  })

  it("routes a speculative-phase dismiss to onSpeculative (plain teardown)", () => {
    const onConfirmed = vi.fn()
    const onSpeculative = vi.fn()
    routeConfirmDismiss("speculative", { onConfirmed, onSpeculative })
    expect(onSpeculative).toHaveBeenCalledTimes(1)
    expect(onConfirmed).not.toHaveBeenCalled()
  })

  it("routes a null-phase dismiss to onSpeculative", () => {
    const onConfirmed = vi.fn()
    const onSpeculative = vi.fn()
    routeConfirmDismiss(null, { onConfirmed, onSpeculative })
    expect(onSpeculative).toHaveBeenCalledTimes(1)
    expect(onConfirmed).not.toHaveBeenCalled()
  })
})
