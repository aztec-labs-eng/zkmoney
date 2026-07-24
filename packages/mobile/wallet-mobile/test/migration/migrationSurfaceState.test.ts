// @vitest-environment jsdom
/**
 * Migration surface state + continue-gate. Automatic redrives (cold launch, foregrounding) park
 * signature-bearing phases behind "Confirm to finish" (`pendingContinue`); in-flow paths drive
 * directly. `deriveMigrationSurface` maps machine state onto banner/sheet/toast/card.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import React from "react"
import { act, render, waitFor } from "@testing-library/react"

const { store, appStateListeners } = vi.hoisted(() => ({
  store: new Map<string, string>(),
  appStateListeners: new Set<(s: string) => void>(),
}))

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: string) => void store.set(k, v),
    removeItem: async (k: string) => void store.delete(k),
  },
}))

vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: (_t: string, cb: (s: string) => void) => {
      appStateListeners.add(cb)
      return { remove: () => appStateListeners.delete(cb) }
    },
  },
}))

vi.mock("../../src/wallet/config", () => ({ TOKEN_DECIMALS: 18 }))

// The barrel (and its test shim) drags @obsidion/sdk → @oxide deep chains that don't resolve in
// this env; the provider only needs migrationFlow, which is dependency-free source.
vi.mock(
  "@obsidion/front-core",
  () => import("../../../../front-core/src/core/migration/migrationFlow"),
)

import { newMigrationRecord, type MigrationRecord, type MigrationSteps } from "@obsidion/front-core"
import { provingProgress } from "@obsidion/proving-progress"
import {
  MigrationFlowProvider,
  type MigrationFlowProviderProps,
} from "../../src/migration/MigrationFlowProvider"
import { useMigrationFlow, type MigrationFlowValue } from "../../src/migration/useMigrationFlow"

const STORAGE_KEY = "@obsidion/migration/active"
const PENDING_KEY = "@obsidion/migration/addressUpdatePending"

const rec = (
  phase: MigrationRecord["phase"],
  extra: Partial<MigrationRecord> = {},
): MigrationRecord => ({
  ...newMigrationRecord("m1", 4, 1000),
  phase,
  ...extra,
})

const persistRec = (r: MigrationRecord) => store.set(STORAGE_KEY, JSON.stringify(r))

const staleOp = {
  operationId: "op1",
  broadcastAtL2Block: 10,
  nullifiers: ["0x01"],
  state: "stale" as const,
}

// Every step hangs forever — keeps the provider's runningRef true for mid-run assertions.
const hangingSteps = new Proxy({}, { get: () => () => new Promise(() => {}) }) as MigrationSteps

function mountProvider(props: Partial<MigrationFlowProviderProps> = {}) {
  let latest: MigrationFlowValue | null = null
  const Probe = () => {
    latest = useMigrationFlow()
    return null
  }
  const createSteps = vi.fn(props.createSteps ?? (() => null))
  const utils = render(
    React.createElement(
      MigrationFlowProvider,
      { frozenVersion: 4, ...props, createSteps },
      React.createElement(Probe),
    ),
  )
  return { get: () => latest!, createSteps, ...utils }
}

const fireForeground = () => act(() => appStateListeners.forEach((cb) => cb("active")))

beforeEach(() => {
  store.clear()
  appStateListeners.clear()
  vi.spyOn(console, "warn").mockImplementation(() => {})
  vi.spyOn(console, "log").mockImplementation(() => {})
})

afterEach(() => {
  act(() => provingProgress.emitSigningEnd())
  vi.restoreAllMocks()
})

describe("continue-gate", () => {
  it("parks a persisted working-phase record on cold launch; continueRun drives", async () => {
    persistRec(rec("withdrawing"))
    const { get, createSteps } = mountProvider()
    await waitFor(() => expect(get().surface.toast).toEqual({ state: "confirm" }))
    expect(createSteps).not.toHaveBeenCalled()
    act(() => get().continueRun())
    expect(createSteps).toHaveBeenCalledWith(4)
    expect(get().surface.toast).toEqual({ state: "working" })
  })

  it("auto-drives awaitingExecution with no publishable work", async () => {
    persistRec(rec("awaitingExecution"))
    const { get, createSteps } = mountProvider()
    await waitFor(() => expect(createSteps).toHaveBeenCalledWith(4))
    expect(get().surface.toast).toEqual({ state: "finishing" })
  })

  it("gates awaitingExecution when publishable work exists (stale operation)", async () => {
    persistRec(rec("awaitingExecution", { operations: { u1: { 0: staleOp } } }))
    const { get, createSteps } = mountProvider()
    await waitFor(() => expect(get().surface.toast).toEqual({ state: "confirm" }))
    expect(createSteps).not.toHaveBeenCalled()
  })

  it("auto redrive never publishes: reconcile-revealed work parks behind confirm", async () => {
    const broadcastOp = { ...staleOp, state: "broadcast" as const }
    const submitWithdrawal = vi.fn(async () => ({ kind: "none-remaining" as const }))
    const steps: MigrationSteps = {
      canonicalAccount: async () => "0xacc",
      buildExit: async () => {
        throw new Error("unused")
      },
      withdrawalLanded: async () => false,
      submitWithdrawal,
      // The broadcast went stale mid-rest — publishable work appears during the auto redrive.
      reconcileOperations: async () => ({ u1: { 0: { ...broadcastOp, state: "stale" as const } } }),
      reclaimed: async () => false,
      reclaim: async () => {},
    }
    persistRec(rec("awaitingExecution", { operations: { u1: { 0: broadcastOp } } }))
    const { get } = mountProvider({ createSteps: () => steps })
    await waitFor(() => expect(get().surface.toast).toEqual({ state: "confirm" }))
    expect(submitWithdrawal).not.toHaveBeenCalled()
    await act(async () => get().continueRun()) // the in-flow tap publishes for real
    await waitFor(() => expect(submitWithdrawal).toHaveBeenCalledTimes(1))
  })

  it("in-flow start drives without gating", async () => {
    const { get, createSteps } = mountProvider()
    act(() => get().startMigration())
    expect(get().surface.sheet).toBe("prompt")
    expect(get().surface.banner).toBeNull()
    await act(async () => get().retry()) // sheet CTA: no updateRegistryAddress → proceeds straight to drive
    expect(createSteps).toHaveBeenCalledWith(4)
    expect(get().surface.toast).toEqual({ state: "working" })
  })

  it("failed in-flow address update keeps the start parked; retry re-runs it then drives", async () => {
    const update = vi
      .fn()
      .mockRejectedValueOnce(new Error("dismissed"))
      .mockResolvedValue(undefined)
    const { get, createSteps } = mountProvider({ account: "0xabc", updateRegistryAddress: update })
    act(() => get().startMigration())
    expect(get().surface.sheet).toBe("prompt")
    await act(async () => get().retry()) // update fails → start stays parked
    expect(get().surface.sheet).toBe("prompt")
    expect(get().surface.banner).toBeNull()
    expect(createSteps).not.toHaveBeenCalled()
    await act(async () => get().retry()) // update succeeds → parked record drives
    expect(createSteps).toHaveBeenCalledWith(4)
    expect(get().surface.toast).toEqual({ state: "working" })
  })

  it("foreground event while a run is executing does not park", async () => {
    persistRec(rec("withdrawing"))
    const { get } = mountProvider({ createSteps: () => hangingSteps })
    await waitFor(() => expect(get().surface.toast).toEqual({ state: "confirm" }))
    act(() => get().continueRun()) // run hangs in-flight
    expect(get().surface.toast).toEqual({ state: "working" })
    fireForeground()
    expect(get().surface.toast).toEqual({ state: "working" })
  })

  it("parks again after each interruption; continueRun resumes both times", async () => {
    persistRec(rec("exiting"))
    const first = mountProvider()
    await waitFor(() => expect(first.get().surface.toast).toEqual({ state: "confirm" }))
    act(() => first.get().continueRun())
    expect(first.createSteps).toHaveBeenCalledWith(4)
    first.unmount()

    persistRec(rec("withdrawing")) // killed later, further along
    const second = mountProvider()
    await waitFor(() => expect(second.get().surface.toast).toEqual({ state: "confirm" }))
    expect(second.createSteps).not.toHaveBeenCalled()
    act(() => second.get().continueRun())
    expect(second.createSteps).toHaveBeenCalledWith(4)
  })
})

describe("surface derivation", () => {
  it("suppresses the banner while the phase is non-idle", async () => {
    persistRec(rec("awaitingExecution"))
    const { get, createSteps } = mountProvider({ detectionCta: "has-migratable" })
    await waitFor(() => expect(createSteps).toHaveBeenCalled())
    expect(get().surface.banner).toBeNull()
    expect(get().surface.toast).toEqual({ state: "finishing" })
  })

  it("addressUpdatePending with no record → address-pending banner, no toast", async () => {
    store.set(PENDING_KEY, JSON.stringify(["0xabc"]))
    const { get } = mountProvider({ account: "0xABC", detectionCta: "has-migratable" })
    await waitFor(() => expect(get().surface.banner).toBe("address-pending"))
    expect(get().surface.toast).toBeNull()
    expect(get().surface.sheet).toBeNull()
  })

  it("unknown CTA → unknown-retry banner", () => {
    const { get } = mountProvider({ detectionCta: "unknown" })
    expect(get().surface.banner).toBe("unknown-retry")
  })

  it("has-migratable CTA at idle → upgrade-available banner", () => {
    const { get } = mountProvider({ detectionCta: "has-migratable" })
    expect(get().surface.banner).toBe("upgrade-available")
  })

  it("amount is empty until the record carries one", async () => {
    persistRec(rec("withdrawing"))
    const { get, unmount } = mountProvider()
    await waitFor(() => expect(get().surface.toast).toEqual({ state: "confirm" }))
    expect(get().amount).toBe("")
    unmount()

    persistRec(rec("withdrawing", { amount: "5000000000000000000" }))
    const second = mountProvider()
    await waitFor(() => expect(second.get().surface.toast).toEqual({ state: "confirm" }))
    expect(second.get().amount).toBe("5")
  })

  it("failed record + addressUpdatePending: failed card wins; retry rewinds the migration", async () => {
    store.set(PENDING_KEY, JSON.stringify(["0xabc"]))
    persistRec(rec("failed", { failedFrom: "withdrawing", error: "boom" }))
    const update = vi.fn()
    const { get, createSteps } = mountProvider({ account: "0xabc", updateRegistryAddress: update })
    await waitFor(() => {
      expect(get().phase).toBe("addressUpdatePending")
      expect(get().surface.card).toBe("failed")
    })
    act(() => get().retry())
    expect(update).not.toHaveBeenCalled()
    expect(createSteps).toHaveBeenCalledWith(4)
    expect(get().surface.card).toBeNull()
    expect(get().surface.toast).toEqual({ state: "working" })
  })

  it("retry from failed returns to the working toast, not the error card", async () => {
    persistRec(rec("failed", { failedFrom: "exiting", error: "boom" }))
    const { get } = mountProvider()
    await waitFor(() => expect(get().surface.card).toBe("failed"))
    expect(get().surface.toast).toBeNull()
    act(() => get().retry())
    expect(get().surface.card).toBeNull()
    expect(get().surface.toast).toEqual({ state: "working" })
  })

  it("signing sub-state flips the working toast while a run is executing", async () => {
    persistRec(rec("withdrawing"))
    const { get } = mountProvider({ createSteps: () => hangingSteps })
    await waitFor(() => expect(get().surface.toast).toEqual({ state: "confirm" }))
    act(() => get().continueRun())
    act(() => provingProgress.emitSigningStart())
    expect(get().surface.toast).toEqual({ state: "signing" })
    act(() => provingProgress.emitSigningEnd())
    expect(get().surface.toast).toEqual({ state: "working" })
  })

  it("signing outside a run (address-update passkey) does not touch the toast", () => {
    const { get } = mountProvider({ detectionCta: "has-migratable" })
    act(() => provingProgress.emitSigningStart())
    expect(get().surface.toast).toBeNull()
    act(() => provingProgress.emitSigningEnd())
  })
})

describe("signature cancel (KTD-2)", () => {
  const throwingSteps = (message: string): MigrationSteps =>
    ({
      canonicalAccount: async () => "0xacc",
      submitWithdrawal: async () => {
        throw new Error(message)
      },
      withdrawalLanded: async () => false,
      reconcileOperations: async (r: MigrationRecord) => r.operations ?? {},
    }) as unknown as MigrationSteps

  it("declined passkey after continueRun re-parks at Confirm to finish, not the error card", async () => {
    persistRec(rec("withdrawing", { canonicalAccount: "0xacc" }))
    const { get } = mountProvider({
      createSteps: () =>
        throwingSteps("v4 exit: master secret unavailable (authentication cancelled?)"),
    })
    await waitFor(() => expect(get().surface.toast).toEqual({ state: "confirm" }))
    act(() => get().continueRun())
    await waitFor(() => expect(get().surface.toast).toEqual({ state: "confirm" }))
    expect(get().surface.card).toBeNull()
    const persisted = JSON.parse(store.get(STORAGE_KEY)!) as MigrationRecord
    expect(persisted.phase).toBe("withdrawing")
    expect(persisted.error).toBeUndefined()
  })

  it("a real failure after continueRun still raises the error card", async () => {
    persistRec(rec("withdrawing", { canonicalAccount: "0xacc" }))
    const { get } = mountProvider({
      createSteps: () => throwingSteps("relayer rejected the payload"),
    })
    await waitFor(() => expect(get().surface.toast).toEqual({ state: "confirm" }))
    act(() => get().continueRun())
    await waitFor(() => expect(get().surface.card).toBe("failed"))
    expect(get().surface.toast).toBeNull()
  })
})
