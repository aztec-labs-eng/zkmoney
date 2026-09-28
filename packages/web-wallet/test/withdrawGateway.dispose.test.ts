/**
 * The withdrawal tracker's disposal reaches the instance the boot built, whether or not the boot
 * has finished, and a boot resuming after the refusal never arms it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { refuse, resetSessionAdmission } from "@obsidion/front-core"

const h = vi.hoisted(() => ({
  tuple: () => Promise.resolve({ portal: "0x70", token: "0xda" } as Record<string, string>),
  tracker: {
    dispose: vi.fn(async () => {}),
    resumeAll: vi.fn(async () => {}),
  },
}))
vi.mock("viem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viem")>()),
  createPublicClient: () => ({}),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111 }),
  l1Transport: () => ({}),
}))
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: () => h.tuple(),
  l1PublicClient: () => ({}),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  resolveWithdrawalWiring: () => ({ portal: "0x70", portalContext: {} }),
  WithdrawalTrackingService: { get: () => h.tracker },
}))

import {
  disposeWithdrawalTracker,
  ensureWithdrawalTracker,
  resetWithdrawalTrackerForTests,
} from "../src/features/withdraw/withdrawGateway"

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
const wallet = { node: {} } as never

beforeEach(() => {
  resetSessionAdmission()
  resetWithdrawalTrackerForTests()
  h.tracker.dispose.mockClear()
  h.tracker.resumeAll.mockReset().mockResolvedValue(undefined)
  h.tuple = () => Promise.resolve({ portal: "0x70", token: "0xda" })
})
afterEach(() => resetSessionAdmission())

describe("disposeWithdrawalTracker", () => {
  it("disposes a booted tracker", async () => {
    expect(await ensureWithdrawalTracker(wallet)).toBe(h.tracker)
    await disposeWithdrawalTracker()
    expect(h.tracker.dispose).toHaveBeenCalledTimes(1)
  })

  it("reaches an instance whose boot is still resuming, without waiting for it", async () => {
    const resume = deferred<void>()
    h.tracker.resumeAll.mockImplementationOnce(() => resume.promise)
    const booting = ensureWithdrawalTracker(wallet)
    await vi.waitFor(() => expect(h.tracker.resumeAll).toHaveBeenCalledTimes(1))
    await disposeWithdrawalTracker()
    expect(h.tracker.dispose).toHaveBeenCalledTimes(1)
    resume.resolve()
    await booting
  })

  it("a boot resuming after the refusal disposes the instance it built and arms nothing", async () => {
    const tuple = deferred<Record<string, string>>()
    h.tuple = () => tuple.promise
    const booting = ensureWithdrawalTracker(wallet)
    refuse()
    await disposeWithdrawalTracker()
    expect(h.tracker.dispose).not.toHaveBeenCalled()
    tuple.resolve({ portal: "0x70", token: "0xda" })
    expect(await booting).toBeNull()
    expect(h.tracker.resumeAll).not.toHaveBeenCalled()
    expect(h.tracker.dispose).toHaveBeenCalledTimes(1)
  })
})
