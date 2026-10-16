import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("wagmi/actions", () => ({ signMessage: vi.fn() }))
vi.mock("../src/features/deposit/wagmi", () => ({ wagmiConfig: vi.fn() }))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ accountServiceUrl: "https://api.wallet.test" }),
}))
vi.mock("../src/features/onboarding/pastUserProof", () => ({
  NotPastUserError: class extends Error {},
}))
const { lookupPastUser, provePastUser } = await import("../src/features/onboarding/pastUserProver")
class FakeWorker {
  static all: FakeWorker[] = []
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  onmessageerror: (() => void) | null = null
  terminate = vi.fn()
  postMessage = vi.fn()
  constructor() {
    FakeWorker.all.push(this)
  }
}
beforeEach(() => {
  FakeWorker.all = []
  vi.stubGlobal("Worker", FakeWorker)
})
afterEach(() => vi.unstubAllGlobals())
describe("past-user worker lifetime", () => {
  it("does not allocate a worker for a cancelled lookup", async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(lookupPastUser("0xaa", controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    })
    expect(FakeWorker.all).toHaveLength(0)
  })

  it("terminates a lookup immediately when its address is discarded", async () => {
    const controller = new AbortController()
    const lookup = lookupPastUser("0xaa", controller.signal)
    const rejection = expect(lookup).rejects.toMatchObject({ name: "AbortError" })
    controller.abort()
    await rejection
    expect(FakeWorker.all[0].terminate).toHaveBeenCalledTimes(1)
  })

  it("terminates after a successful lookup and removes the cancellation listener", async () => {
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, "removeEventListener")
    const lookup = lookupPastUser("0xaa", controller.signal)
    const worker = FakeWorker.all[0]
    worker.onmessage?.({ data: { ok: true, eligible: true } })
    await expect(lookup).resolves.toBe(true)
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function))
    controller.abort()
    expect(worker.terminate).toHaveBeenCalledTimes(1)
  })

  it("terminates a proving worker when its response cannot be decoded", async () => {
    const proof = provePastUser({ signature: "0xaa", owner: "0xbb" })
    const rejection = expect(proof).rejects.toThrow("unreadable reply")
    const worker = FakeWorker.all[0]
    worker.onmessageerror?.()
    await rejection
    expect(worker.terminate).toHaveBeenCalledTimes(1)
  })
})
