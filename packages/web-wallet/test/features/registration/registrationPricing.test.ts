// The row's fee and the schedule as session queries: read once something asks, retried on their
// backoff while subscribed or at once, and built for a visitor's session too.
import { afterEach, describe, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { REGISTRATION_SWEEP_FEE } from "@obsidion/core/constants"
import { memoryStore, queries } from "@obsidion/front-core"
import type { RegistrationSchedule } from "@obsidion/core/types"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import {
  registrationPricing,
  retryPricing,
} from "@obsidion/wallet-features/flows/registration/registrationPricing"
import { askRules } from "../../../src/app/askRules"
import { namespaceOf, switchSession } from "../../../src/session/session"
import { testPage, closeTestSession } from "../../support/page"
import { PAID, RANDOM } from "../../support/registrationPrices"
import { fakeClock, flush } from "../../../../front-core/test/engine/taskTable"
fakeClock()
const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
  closeTestSession()
})

function pricing(schedule: RegistrationSchedule = PAID) {
  const reads = { rowFee: vi.fn(async () => 0n), schedule: vi.fn(async () => schedule) }
  const query = queries({
    pace: createPace({ signalled: false }),
    visible: memoryStore(true),
    now: () => Date.now(),
  })
  const built = registrationPricing(query, reads, askRules)
  return { ...built, reads }
}

describe("registrationPricing", () => {
  it("reads nothing until asked, and the schedule without the row's fee", async () => {
    const p = pricing()
    await flush()
    expect(p.reads.schedule).not.toHaveBeenCalled()
    expect(await p.registrationSchedule.read()).toEqual(PAID)
    expect(p.reads.rowFee).not.toHaveBeenCalled()
    expect(await p.registrationRowFee.read()).toBe(0n)
  })

  it.each([
    ["none where it prices zero", { min: 0n, fee: 0n }, null],
    [
      "none at a fee under what every registration pays",
      { min: PAID.min, fee: REGISTRATION_SWEEP_FEE - 1n },
      null,
    ],
    ["one at a fee of just that", RANDOM, RANDOM],
  ])("takes %s, on a row that demands nothing", async (_, schedule, taken) => {
    expect(await pricing(schedule).registrationSchedule.read()).toEqual(taken)
  })

  it("reads a failed fee again after 2 s, doubling to 30 s", async () => {
    const p = pricing()
    p.reads.rowFee.mockRejectedValue(new Error("rpc"))
    ends.push(p.registrationRowFee.subscribe(() => {}))
    await flush()
    for (const [i, wait] of [2_000, 4_000, 8_000, 16_000, 30_000, 30_000].entries()) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(p.reads.rowFee).toHaveBeenCalledTimes(i + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(p.reads.rowFee).toHaveBeenCalledTimes(i + 2)
    }
  })

  it("reads a failed fee again at once on retry, and leaves a read one alone", async () => {
    const p = pricing()
    p.reads.rowFee.mockRejectedValueOnce(new Error("rpc"))
    ends.push(p.registrationRowFee.subscribe(() => {}))
    await flush()
    expect(p.registrationRowFee.get().status).toBe("failed")
    retryPricing(p)
    await flush()
    expect(p.registrationRowFee.get()).toEqual({ status: "ready", value: 0n, refreshing: false })
    retryPricing(p)
    await flush()
    expect(p.reads.rowFee).toHaveBeenCalledTimes(2)
  })

  it("is a visitor's session's too, unread until asked", () => {
    const visitor = switchSession(namespaceOf(null), pageSessionDeps(testPage()))
    expect(visitor.registrationRowFee.get().status).toBe("pending")
    expect(visitor.registrationSchedule.get().status).toBe("pending")
  })
})
