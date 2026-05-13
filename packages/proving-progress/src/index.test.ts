import { afterEach, describe, expect, it } from "vitest"
import {
  type ParkedProveStatusEvent,
  type ProvingOperationContext,
  ProvingStage,
  provingProgress,
  type ProvingProgressEvent,
  type TerminalStateEvent,
} from "./index.js"

afterEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
  // Snapshot map and dedupe table are reset by emitReset (also clears all
  // listeners for stage events; we ran removeAllListeners above to flush
  // test-installed listeners regardless).
  provingProgress.emitReset()
})

describe("provingProgress singleton", () => {
  it("ProvingStage const exposes the four named stages", () => {
    expect(ProvingStage.Simulating).toBe("simulating")
    expect(ProvingStage.Witgen).toBe("witgen")
    expect(ProvingStage.Proving).toBe("proving")
    expect(ProvingStage.Mining).toBe("mining")
  })

  it("emitStageStart fires stage-start with payload shape", () => {
    const events: ProvingProgressEvent[] = []
    provingProgress.on("stage-start", (e: ProvingProgressEvent) => events.push(e))
    provingProgress.emitStageStart(ProvingStage.Simulating)
    expect(events).toHaveLength(1)
    expect(events[0]?.stage).toBe(ProvingStage.Simulating)
    expect(typeof events[0]?.startTime).toBe("number")
  })

  it("emitStageStart accepts an optional operationId correlator (U2)", () => {
    const events: ProvingProgressEvent[] = []
    provingProgress.on("stage-start", (e: ProvingProgressEvent) => events.push(e))
    provingProgress.emitStageStart(ProvingStage.Witgen, "send_42")
    expect(events[0]?.operationId).toBe("send_42")
  })

  it("emitStageComplete fires stage-complete with stage payload", () => {
    const events: { stage: ProvingStage }[] = []
    provingProgress.on("stage-complete", (e: { stage: ProvingStage }) => events.push(e))
    provingProgress.emitStageComplete(ProvingStage.Mining)
    expect(events).toEqual([{ stage: ProvingStage.Mining }])
  })

  it("emitReset fires reset listener", () => {
    let called = 0
    provingProgress.on("reset", () => called++)
    provingProgress.emitReset()
    expect(called).toBe(1)
  })

  it("off(event, handler) removes a specific listener", () => {
    let called = 0
    const handler = () => called++
    provingProgress.on("stage-start", handler)
    provingProgress.off("stage-start", handler)
    provingProgress.emitStageStart(ProvingStage.Proving)
    expect(called).toBe(0)
  })

  it("removeAllListeners() clears every subscription", () => {
    let a = 0
    let b = 0
    provingProgress.on("stage-start", () => a++)
    provingProgress.on("stage-complete", () => b++)
    provingProgress.removeAllListeners()
    provingProgress.emitStageStart(ProvingStage.Simulating)
    provingProgress.emitStageComplete(ProvingStage.Simulating)
    expect(a).toBe(0)
    expect(b).toBe(0)
  })

  it("zero-listener emit is a no-op", () => {
    expect(() => provingProgress.emitStageStart(ProvingStage.Witgen)).not.toThrow()
    expect(() => provingProgress.emitReset()).not.toThrow()
  })
})

// ─── U2 additions ───────────────────────────────────────────────────────────

const newCtx = (
  overrides: Partial<ProvingOperationContext> = {},
): ProvingOperationContext => ({
  abortController: new AbortController(),
  operationId: "send_test",
  kind: "send",
  state: "active",
  ...overrides,
})

describe("provingProgress operation-context registry (U2)", () => {
  it("happy path: register / read / clear", () => {
    const ctx = newCtx()
    provingProgress.registerOperationContext(ctx)
    expect(provingProgress.getCurrentOperationContext()).toBe(ctx)
    expect(provingProgress.getCurrentOperationId()).toBe("send_test")
    provingProgress.clearOperationContext()
    expect(provingProgress.getCurrentOperationContext()).toBeUndefined()
  })

  it("single-flight: re-register throws LocalProvingInFlight; original survives", () => {
    const original = newCtx({ operationId: "first" })
    provingProgress.registerOperationContext(original)
    expect(() =>
      provingProgress.registerOperationContext(newCtx({ operationId: "second" })),
    ).toThrow("LocalProvingInFlight")
    expect(provingProgress.getCurrentOperationContext()).toBe(original)
  })

  it("setOperationContextState mutates the registered context", () => {
    const ctx = newCtx()
    provingProgress.registerOperationContext(ctx)
    expect(ctx.state).toBe("active")
    provingProgress.setOperationContextState("suspended")
    expect(ctx.state).toBe("suspended")
    provingProgress.setOperationContextState("active")
    expect(ctx.state).toBe("active")
  })

  it("setOperationContextState is a no-op when no context registered", () => {
    expect(() => provingProgress.setOperationContextState("suspended")).not.toThrow()
    expect(provingProgress.getCurrentOperationContext()).toBeUndefined()
  })
})

describe("provingProgress terminal-state event (U2)", () => {
  it("accepts cancelled-local with kind 'send' and required operationId", () => {
    const events: TerminalStateEvent[] = []
    provingProgress.on("terminal-state", (e: TerminalStateEvent) => events.push(e))
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "send",
      operationId: "send_1_1000",
    })
    expect(events).toEqual([
      { state: "cancelled-local", kind: "send", operationId: "send_1_1000" },
    ])
  })

  it("rejects cancelled-local missing operationId (round-4 dedupe requirement)", () => {
    expect(() =>
      provingProgress.emitTerminalState({
        state: "cancelled-local",
        kind: "send",
      } as unknown as TerminalStateEvent),
    ).toThrow(/operationId/)
  })

  it("dedupes cancelled-local emissions with the same operationId (round-4 MUST-FIX 6)", () => {
    const events: TerminalStateEvent[] = []
    provingProgress.on("terminal-state", (e: TerminalStateEvent) => events.push(e))
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "send",
      operationId: "send_dedupe_1",
      phase: "pre-submit",
    })
    // Second emission for the same op id (e.g. wallet catch firing later)
    // is dropped — first emission with phase: "pre-submit" wins.
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "send",
      operationId: "send_dedupe_1",
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      state: "cancelled-local",
      operationId: "send_dedupe_1",
      phase: "pre-submit",
    })
  })

  it("accepts non-cancelled-local terminal states across replacement-leg kinds", () => {
    const events: TerminalStateEvent[] = []
    provingProgress.on("terminal-state", (e: TerminalStateEvent) => events.push(e))
    provingProgress.emitTerminalState({ state: "mined-as-original", kind: "cancel" })
    provingProgress.emitTerminalState({ state: "mined-as-replacement", kind: "speedup" })
    provingProgress.emitTerminalState({ state: "both-failed", kind: "cancel" })
    expect(events).toHaveLength(3)
  })

  it("accepts cancelled-local with each OriginalFlowKind (send | withdraw | paylink-create | paylink-claim | paylink-refund)", () => {
    const events: TerminalStateEvent[] = []
    provingProgress.on("terminal-state", (e: TerminalStateEvent) => events.push(e))
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "send",
      operationId: "send_orig_1",
    })
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "withdraw",
      operationId: "withdraw_orig_1",
    })
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "paylink-create",
      operationId: "paylink_orig_1",
    })
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "paylink-claim",
      operationId: "paylink_claim_orig_1",
    })
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "paylink-refund",
      operationId: "paylink_refund_orig_1",
    })
    expect(events).toHaveLength(5)
    expect(events.map((e) => e.kind)).toEqual([
      "send",
      "withdraw",
      "paylink-create",
      "paylink-claim",
      "paylink-refund",
    ])
  })

  it("dedupes cancelled-local for paylink-claim and paylink-refund by (kind, operationId)", () => {
    const events: TerminalStateEvent[] = []
    provingProgress.on("terminal-state", (e: TerminalStateEvent) => events.push(e))
    // First emission per (kind, opId) wins; second is dropped.
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "paylink-claim",
      operationId: "paylink_claim_dedupe_1",
      phase: "pre-submit",
    })
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "paylink-claim",
      operationId: "paylink_claim_dedupe_1",
    })
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "paylink-refund",
      operationId: "paylink_refund_dedupe_1",
      phase: "pre-submit",
    })
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "paylink-refund",
      operationId: "paylink_refund_dedupe_1",
    })
    expect(events).toHaveLength(2)
    expect(events.map((e) => e.kind)).toEqual(["paylink-claim", "paylink-refund"])
    expect(events.every((e) => e.state === "cancelled-local" && e.phase === "pre-submit")).toBe(true)
  })

  it("error message for non-original kind enumerates paylink-claim and paylink-refund", () => {
    expect(() =>
      provingProgress.emitTerminalState({
        state: "cancelled-local",
        kind: "cancel",
      } as unknown as TerminalStateEvent),
    ).toThrow(/paylink-claim/)
    expect(() =>
      provingProgress.emitTerminalState({
        state: "cancelled-local",
        kind: "speedup",
      } as unknown as TerminalStateEvent),
    ).toThrow(/paylink-refund/)
  })

  it("does NOT dedupe cancelled-local across different kinds (compound key includes kind)", () => {
    const events: TerminalStateEvent[] = []
    provingProgress.on("terminal-state", (e: TerminalStateEvent) => events.push(e))
    // Same operationId, different kinds — both must pass through. The
    // compound dedupe key `cancelled-local:${kind}:${opId}` keeps these
    // disjoint so a future cross-kind bug can't silently swallow events.
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "send",
      operationId: "shared_1",
    })
    provingProgress.emitTerminalState({
      state: "cancelled-local",
      kind: "withdraw",
      operationId: "shared_1",
    })
    expect(events).toHaveLength(2)
    expect(events.map((e) => e.kind)).toEqual(["send", "withdraw"])
  })

  it("runtime guard rejects cancelled-local with replacement-leg kind (defense-in-depth)", () => {
    expect(() =>
      // Cast bypasses the TS narrowing — the wallet code can't construct this
      // shape via the typed API, but JS callers / hand-rolled callers might.
      provingProgress.emitTerminalState({
        state: "cancelled-local",
        kind: "speedup",
      } as unknown as TerminalStateEvent),
    ).toThrow(/cancelled-local is only valid for original-flow kinds/)
  })
})

describe("provingProgress parked-prove status (U2 / R27)", () => {
  it("emitParkedProveStatus fires with the supplied status", () => {
    const events: ParkedProveStatusEvent[] = []
    provingProgress.on("parked-prove-status", (e: ParkedProveStatusEvent) => events.push(e))
    provingProgress.emitParkedProveStatus("pending")
    provingProgress.emitParkedProveStatus("ready")
    provingProgress.emitParkedProveStatus("failed")
    provingProgress.emitParkedProveStatus("none")
    expect(events.map((e) => e.status)).toEqual(["pending", "ready", "failed", "none"])
  })
})

describe("provingProgress hot-reload-safe singleton", () => {
  it("re-importing the module via globalThis returns the same instance", async () => {
    // Verify the singleton lives on globalThis.__obsidionProvingProgress.
    const globalKey = "__obsidionProvingProgress"
    const fromGlobal = (globalThis as unknown as Record<string, unknown>)[globalKey]
    expect(fromGlobal).toBe(provingProgress)
  })
})

describe("provingProgress getCurrentStageSnapshot (U2)", () => {
  it("returns null for an op id that has never seen events", () => {
    expect(provingProgress.getCurrentStageSnapshot("unknown_op")).toBeNull()
  })

  it("captures last-seen stage + completed set per op id", () => {
    provingProgress.emitStageStart(ProvingStage.Simulating, "snap_op_1")
    provingProgress.emitStageComplete(ProvingStage.Simulating, "snap_op_1")
    provingProgress.emitStageStart(ProvingStage.Witgen, "snap_op_1")
    const snap = provingProgress.getCurrentStageSnapshot("snap_op_1")
    expect(snap).not.toBeNull()
    expect(snap?.stage).toBe(ProvingStage.Witgen)
    expect(snap?.completed[ProvingStage.Simulating]).toBe(true)
    expect(snap?.completed[ProvingStage.Witgen]).toBe(false)
  })

  it("snapshot survives clearOperationContext (round-2 MUST-FIX 3)", () => {
    const ctx: ProvingOperationContext = {
      abortController: new AbortController(),
      operationId: "snap_op_clear",
      kind: "send",
      state: "active",
      submitStarted: false,
    }
    provingProgress.registerOperationContext(ctx)
    provingProgress.emitStageStart(ProvingStage.Proving, "snap_op_clear")
    provingProgress.clearOperationContext()
    // Normal-path withProvingScope clears the registry context BEFORE submit
    // completes. The snapshot must NOT be cleared with it — the user-visible
    // stage history is still in flight.
    const snap = provingProgress.getCurrentStageSnapshot("snap_op_clear")
    expect(snap?.stage).toBe(ProvingStage.Proving)
  })

  it("registerOperationContext resets the snapshot for that op id", () => {
    provingProgress.emitStageStart(ProvingStage.Simulating, "snap_op_reuse")
    expect(provingProgress.getCurrentStageSnapshot("snap_op_reuse")?.stage).toBe(
      ProvingStage.Simulating,
    )
    const ctx: ProvingOperationContext = {
      abortController: new AbortController(),
      operationId: "snap_op_reuse",
      kind: "send",
      state: "active",
      submitStarted: false,
    }
    provingProgress.registerOperationContext(ctx)
    // Reset deletes the entry — fresh state means no snapshot yet.
    expect(provingProgress.getCurrentStageSnapshot("snap_op_reuse")).toBeNull()
  })

  it("does not cross-contaminate snapshots across op ids", () => {
    provingProgress.emitStageStart(ProvingStage.Simulating, "snap_op_a")
    provingProgress.emitStageStart(ProvingStage.Mining, "snap_op_b")
    expect(provingProgress.getCurrentStageSnapshot("snap_op_a")?.stage).toBe(
      ProvingStage.Simulating,
    )
    expect(provingProgress.getCurrentStageSnapshot("snap_op_b")?.stage).toBe(
      ProvingStage.Mining,
    )
  })
})
