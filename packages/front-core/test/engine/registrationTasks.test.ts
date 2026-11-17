// @vitest-environment node
// The Tasks a session's registration runs, as one front-core call composes them.
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ObsidionWallet } from "@obsidion/sdk"
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import type { DetectionDeps } from "../../src/core/registration/registrationDetection"
import { startRuntime } from "../../src/engine/runtime"
import { fixed } from "../../src/engine/service"
import { memoryStore } from "../../src/engine/store"
import {
  registrationTasks,
  type RegistrationTasksDeps,
  type SeedingDeps,
} from "../../src/engine/registrationTasks"
import { pendingRegistration } from "../__test-helpers__/registrationFixtures"
import { fakeClock, flush, later, sessions } from "./taskTable"

fakeClock()
const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
})

const READS = {} as DetectionDeps

function deps(over: Partial<RegistrationTasksDeps> = {}): RegistrationTasksDeps {
  const loaded = { loaded: true, failed: false }
  return {
    registrations: { view: memoryStore({ records: [pendingRegistration()], ...loaded }).readonly },
    sipaDeposits: { view: memoryStore({ records: [], ...loaded }).readonly },
    withdrawals: { list: memoryStore({ records: [], hydrated: true }).readonly },
    identity: memoryStore({ value: null, ...loaded }).readonly,
    asks: REGISTRATION_ASK_DEPOSIT_TOTAL,
    reads: () => fixed("registrationReads", READS),
    registrationRecovery: { refunded: () => false, reconcile: async () => {} },
    sweepFee: {} as never,
    registrationSchedule: {} as never,
    now: () => Date.now(),
    signedIn: () => false,
    save: async () => {},
    linkFunds: () => false,
    confirmTag: async () => {},
    seeding: null,
    ...over,
  }
}

describe("registrationTasks", () => {
  it("composes detection, identity, refunds and entry, and seeds only for an account", () => {
    const visitor = registrationTasks(deps())
    expect(
      [visitor.detection, visitor.identity, visitor.refunds, visitor.entry].map((t) => t.name),
    ).toEqual([
      "registrationDetection",
      "registrationIdentity",
      "registrationRefunds",
      "registrationEntry",
    ])
    expect(visitor.seeding).toEqual([])
    const wallet = later<ObsidionWallet>("wallet").service
    const account = registrationTasks(deps({ seeding: { wallet, own: {} as SeedingDeps } }))
    expect(account.seeding.map((t) => t.name)).toEqual(["registrationRederive", "registrationHeal"])
  })

  it("detects an open registration with the front's own tick", async () => {
    const tick = vi.fn(async () => ({ outcome: "pending" as const, nextMs: 0 }))
    const h = sessions(startRuntime)
    ends.push(h.end)
    h.tasks.push(registrationTasks(deps({ tick })).detection)
    h.start()
    await flush()
    expect(tick).toHaveBeenCalledWith(READS)
  })
})
