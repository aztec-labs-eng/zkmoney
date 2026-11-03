import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { memoryStore, type RegistrationStore } from "@obsidion/front-core"
import type { WebWalletConfig } from "../../../src/config/env"
import {
  startDetectionLoop,
  type WebDetectionDeps,
} from "../../../src/features/registration/webRegistration"
import { pendingRecord } from "../../support/registrationFixtures"

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
})
afterEach(() => {
  vi.useRealTimers()
})

it("waits out a tick's retry floor when a record write or a visible tab asks for a tick", async () => {
  const record = pendingRecord({ fundedAt: 1, startTime: Date.now() - 60_000 })
  const view = memoryStore({ records: [record], loaded: true, failed: false })
  const tick = vi.fn(async () => ({ outcome: "pending" as const, nextMs: 60_000 }))
  const stop = startDetectionLoop(
    { l1ChainId: record.l1ChainId } as WebWalletConfig,
    { view: view.readonly } as unknown as Pick<RegistrationStore, "view">,
    { buildDeps: async () => ({} as WebDetectionDeps), tick },
  )
  // The first tick runs within the fast cadence and its jitter.
  await vi.advanceTimersByTimeAsync(15_000)
  expect(tick).toHaveBeenCalledTimes(1)
  view.set({ records: [{ ...record, retries: 1 }], loaded: true, failed: false })
  document.dispatchEvent(new Event("visibilitychange"))
  await vi.advanceTimersByTimeAsync(49_000)
  expect(tick).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(26_000)
  expect(tick).toHaveBeenCalledTimes(2)
  stop()
})
