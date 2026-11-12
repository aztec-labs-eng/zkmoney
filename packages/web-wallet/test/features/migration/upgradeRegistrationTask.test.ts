// @vitest-environment node
// The account's registration on this version as the upgrade check reads it, the rail first.
import { fixed, WalletError } from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { HistoricResidualSummary } from "../../../src/features/migration/historicResiduals"
import {
  CHECK_RUN_MS,
  PROBE_READ_MS,
  QUOTE_READ_MS,
  RAIL_READ_MS,
  REGISTERED_HERE_READ_MS,
} from "../../../src/features/migration/upgradeCheck"
import type { RegistrationPending } from "../../../src/features/registration/registrationRail"
import { closeSession } from "../../../src/session/session"
import { setIdentity } from "../../support/identity"
import { pendingRecord, seedRegistration } from "../../support/registrationFixtures"
import { openTestSession } from "../../support/session"
import {
  boot,
  FLOW,
  flush,
  hung,
  old,
  onFlow,
  quoted,
  stopChecks,
} from "../../support/upgradeChecks"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  stopChecks()
  closeSession()
  vi.useRealTimers()
})

describe("the account's registration", () => {
  const HOLDS: RegistrationPending = { pending: "message" }

  it("fails a sponsored rail read that fails, and retries it once the rail reads (case 5)", async () => {
    let waiting: RegistrationPending | false = { pending: "read-error" }
    const { check, rail, run, status } = boot(async () => onFlow([]), { rail: async () => waiting })
    run.set(FLOW)
    await flush()
    expect(check()?.state).toBe("failed")
    expect(status.get().state).toBe("failed")
    // The rail's own poll reads it again.
    waiting = false
    rail.refresh()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(check()?.state).toBe("answered")
    expect(status.get().state).toBe("none")
  })

  it("reads the rail's last answer on a wake, reloading no final one", async () => {
    const { check, rails, run, wake } = boot(async () => onFlow([]))
    run.set(FLOW)
    await flush()
    expect(check()?.state).toBe("answered")
    await wake()
    await flush()
    expect(check()?.state).toBe("answered")
    expect(rails).toHaveLength(1)
  })

  it.each<[string, HistoricResidualSummary[]]>([
    ["nothing left", []],
    ["an old version no batch affords", [old("0a")]],
  ])(
    "fails a sponsored rail read that never answers at its bound, with %s (case 6)",
    async (_, residuals) => {
      const { check, run, status } = boot(async () => onFlow(residuals), {
        quote: async () => quoted(0n),
        rail: hung,
      })
      run.set(FLOW)
      await vi.advanceTimersByTimeAsync(RAIL_READ_MS - 1)
      expect(status.get().state).toBe("checking")
      await vi.advanceTimersByTimeAsync(1)
      expect(check()).toMatchObject({ state: "failed", failure: { code: "timeout" } })
      expect(status.get().state).toBe("failed")
    },
  )

  it.each<[string, () => Promise<boolean>, number]>([
    ["fails", async () => Promise.reject(new WalletError("unknown", "a store read failed")), 0],
    ["never answers", hung, REGISTERED_HERE_READ_MS],
  ])(
    "fails a read of this browser's registrations that %s, at its bound (case 9)",
    async (_, registeredHere, ms) => {
      const { check, run, status } = boot(async () => onFlow([]), {
        rail: async () => HOLDS,
        registeredHere,
      })
      run.set(FLOW)
      await vi.advanceTimersByTimeAsync(ms)
      expect(check()).toMatchObject({
        state: "answered",
        answer: { registration: { failed: true } },
      })
      expect(status.get().state).toBe("failed")
    },
  )

  it("reads a named account the rail holds as finishing, until this browser holds its registration", async () => {
    await setIdentity({ handle: "taga" })
    const { run, status, wake } = boot(async () => onFlow([]), {
      session: openTestSession(),
      account: fixed("account", {
        getAddress: () => ({ toString: () => "0xABC" }),
      } as unknown as ObsidionAccount),
      rail: async () => HOLDS,
    })
    run.set(FLOW)
    await flush()
    expect(status.get()).toMatchObject({ state: "finishing", registration: true })
    await seedRegistration(pendingRecord({ l2Address: "0xAbC" }))
    wake()
    await flush()
    expect(status.get()).toMatchObject({ state: "none", registration: false })
  })

  it("ends finishing once the rail carries the account, with no check again", async () => {
    await setIdentity({ handle: "taga" })
    let waiting: RegistrationPending | false = HOLDS
    const { check, rail, run, status } = boot(async () => onFlow([]), {
      session: openTestSession(),
      account: fixed("account", {
        getAddress: () => ({ toString: () => "0xABC" }),
      } as unknown as ObsidionAccount),
      rail: async () => waiting,
    })
    run.set(FLOW)
    await flush()
    expect(status.get()).toMatchObject({ state: "finishing", registration: true })
    waiting = false
    rail.refresh()
    await flush()
    expect(status.get()).toMatchObject({ state: "none", registration: false })
    expect(check()).toMatchObject({ answer: { registration: { finishing: true } } })
  })

  it.each<[string, Parameters<typeof boot>[1]]>([
    ["a nameless account the rail holds", { handle: undefined, rail: async () => HOLDS }],
    ["an account the rail carries", {}],
  ])("settles %s without reading this browser's registrations", async (_, over) => {
    const { run, status } = boot(async () => onFlow([]), { ...over, registeredHere: hung })
    run.set(FLOW)
    await flush()
    expect(status.get().state).toBe("none")
  })

  it.each<[string, Parameters<typeof boot>[1], HistoricResidualSummary[]]>([
    ["a record that needs its update", { registration: async () => true }, []],
    ["an old version's funds", { quote: async () => quoted(5n) }, [old("0a")]],
  ])("offers %s without waiting for the rail", async (_, over, residuals) => {
    const { run, status } = boot(async () => onFlow(residuals), { ...over, rail: hung })
    run.set(FLOW)
    await flush()
    expect(status.get().state).toBe("offered")
  })

  it("joins the rail's load in flight on a backoff retry", async () => {
    // The rail is read once two unanswered quotes end, a second before the run's bound.
    const probed = onFlow([old("0a"), old("0b")])
    const { check, rails } = boot(
      () => new Promise((resolve) => setTimeout(() => resolve(probed), PROBE_READ_MS - 1_000)),
      { rail: hung },
    )
    await vi.advanceTimersByTimeAsync(CHECK_RUN_MS)
    expect(check()).toMatchObject({ run: 1, state: "failed", failure: { code: "timeout" } })
    expect(rails).toHaveLength(1)
    // The retry joins each load in flight, the rail's last.
    await vi.advanceTimersByTimeAsync(5_000 + 2 * QUOTE_READ_MS + 1_000)
    expect(check()!.run).toBe(2)
    expect(rails).toHaveLength(1)
  })
})
