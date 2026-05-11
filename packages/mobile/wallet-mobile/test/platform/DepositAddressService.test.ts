import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DepositAddressService } from "../../src/platform/DepositAddressService"

const DEPOSIT_ADDRESS = "0xDe00000000000000000000000000000000000001"

function mockAbortableFetch(error = new Error("aborted")) {
  vi.mocked(fetch).mockImplementation(((_url: string, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal
      if (signal?.aborted) {
        reject(error)
        return
      }
      signal?.addEventListener("abort", () => reject(error), { once: true })
    })
  }) as typeof fetch)
}

describe("DepositAddressService", () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.stubGlobal("fetch", vi.fn())
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("returns the gateway-provided deposit address", async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ depositAddress: DEPOSIT_ADDRESS }),
    } as Response)
    const service = new DepositAddressService("https://gateway.example", 25)

    await expect(service.getDepositAddress("alice")).resolves.toBe(DEPOSIT_ADDRESS)
    expect(fetch).toHaveBeenCalledWith(
      "https://gateway.example/deposit-address/alice",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it("aborts hung gateway requests after the timeout", async () => {
    vi.useFakeTimers()
    mockAbortableFetch()
    const service = new DepositAddressService("https://gateway.example", 25)

    const request = service.getDepositAddress("alice")
    const expectation = expect(request).rejects.toThrow("aborted")
    await vi.advanceTimersByTimeAsync(25)

    await expectation
  })
})
