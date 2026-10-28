import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  PROBE_FIRST_WAIT_MS,
  RECORD_CHECK_WAIT_MS,
  UpgradeFirst,
} from "../../../../src/features/migration/upgradeFirst"

// The probe's boot stage waits on the v6 balance, which these tests never reach.
const newGate = () => new UpgradeFirst(() => new Promise(() => {}))

/** Whether `promise` has settled once pending callbacks run. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false
  void promise.then(() => (done = true))
  await vi.advanceTimersByTimeAsync(0)
  return done
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("UpgradeFirst", () => {
  it("lets v6 start at once when the record is current, and the probe wait for its stage", async () => {
    const gate = newGate()
    const v6 = gate.v6MayStart()
    const probe = gate.probeMayStart()

    gate.recordChecked(false)

    expect(await settled(v6)).toBe(true)
    expect(await settled(probe)).toBe(false)
  })

  it("starts the probe at once for a stale record and holds v6 until it answers", async () => {
    const gate = newGate()
    const v6 = gate.v6MayStart()
    const probe = gate.probeMayStart()

    gate.recordChecked(true)

    expect(await settled(probe)).toBe(true)
    expect(await settled(v6)).toBe(false)
    gate.probeAnswered()
    expect(await settled(v6)).toBe(true)
  })

  it("keeps the first answer, so this browser's last check outranks the record", async () => {
    const gate = newGate()
    gate.recordChecked(false)
    gate.recordChecked(true)

    expect(await settled(gate.v6MayStart())).toBe(true)
  })

  it.each([
    ["the record check never answers", () => {}, RECORD_CHECK_WAIT_MS],
    [
      "the probe never answers",
      (gate: InstanceType<typeof UpgradeFirst>) => gate.recordChecked(true),
      PROBE_FIRST_WAIT_MS,
    ],
  ])("lets v6 start when %s", async (_, act, ms) => {
    const gate = newGate()
    act(gate)
    const v6 = gate.v6MayStart()

    await vi.advanceTimersByTimeAsync(ms - 1)
    expect(await settled(v6)).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await settled(v6)).toBe(true)
  })
})
