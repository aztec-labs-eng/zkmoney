import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import { DepositStorage } from "../../../src/core/services/deposits/DepositStorage"
import { DepositTrackingService } from "../../../src/core/services/deposits/DepositTrackingService"
import { registerAwaitingFundsDeposit } from "../../../src/core/services/deposits/registerDeposit"

const STEALTH = "0xabcdef0123456789abcdef0123456789abcdef01" as Address

describe("registerAwaitingFundsDeposit", () => {
  beforeEach(() => {
    resetSingleton(DepositStorage as unknown as { instance: DepositStorage | null })
    DepositTrackingService.reset()
  })

  it("writes the awaiting_funds record before kicking the tracker (ordering invariant)", async () => {
    const adapter = new InMemoryStorageAdapter()
    const storage = DepositStorage.get(adapter)
    const tracker = DepositTrackingService.get({
      store: storage,
      gatewayUrl: "https://gateway.example.com",
      tokenDecimals: 6,
    })

    const order: string[] = []
    const upsertSpy = vi.spyOn(storage, "upsert").mockImplementation(async (..._args) => {
      order.push("upsert")
      // Return a minimal stub — registerAwaitingFundsDeposit ignores the result.
      return {} as never
    })
    const trackSpy = vi.spyOn(tracker, "track").mockImplementation(async () => {
      order.push("track")
    })

    await registerAwaitingFundsDeposit({
      stealthAddress: STEALTH,
      l1ChainId: 11155111,
      storage,
      tracker,
    })

    // Wait one tick so the `void tracker.track(...)` microtask resolves before assertion.
    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    expect(upsertSpy).toHaveBeenCalledTimes(1)
    expect(trackSpy).toHaveBeenCalledTimes(1)
    expect(order).toEqual(["upsert", "track"])
  })

  it("does not await tracker.track — registerAwaitingFundsDeposit resolves even if tracking is pending", async () => {
    // If a future change accidentally turns `void tracker.track(...)` into
    // `await tracker.track(...)`, this test fails because the awaited
    // never-resolving promise would block registerAwaitingFundsDeposit
    // from settling.
    const adapter = new InMemoryStorageAdapter()
    const storage = DepositStorage.get(adapter)
    const tracker = DepositTrackingService.get({
      store: storage,
      gatewayUrl: "https://gateway.example.com",
      tokenDecimals: 6,
    })

    vi.spyOn(storage, "upsert").mockResolvedValue({} as never)
    // A promise that never resolves: an `await` on this would hang forever.
    vi.spyOn(tracker, "track").mockReturnValue(new Promise<void>(() => {}))

    let settled = false
    const startedAt = Date.now()
    await Promise.race([
      registerAwaitingFundsDeposit({
        stealthAddress: STEALTH,
        l1ChainId: 11155111,
        storage,
        tracker,
      }).then(() => {
        settled = true
      }),
      // Hard-cap so a regression manifests as a test timeout failure
      // rather than hanging the whole suite.
      new Promise<void>((resolve) => setTimeout(resolve, 100)),
    ])

    expect(settled).toBe(true)
    expect(Date.now() - startedAt).toBeLessThan(100)
  })

  it("forwards opts.tokenSymbol and opts.amount to both the storage upsert and the tracker", async () => {
    const adapter = new InMemoryStorageAdapter()
    const storage = DepositStorage.get(adapter)
    const tracker = DepositTrackingService.get({
      store: storage,
      gatewayUrl: "https://gateway.example.com",
      tokenDecimals: 6,
    })

    const upsertSpy = vi.spyOn(storage, "upsert").mockResolvedValue({} as never)
    const trackSpy = vi.spyOn(tracker, "track").mockResolvedValue()

    await registerAwaitingFundsDeposit({
      stealthAddress: STEALTH,
      l1ChainId: 11155111,
      storage,
      tracker,
      opts: { tokenSymbol: "USDC", amount: "12.5", walletName: "Coinbase" },
    })

    expect(upsertSpy).toHaveBeenCalledWith(
      STEALTH,
      { phase: "awaiting_funds" },
      expect.objectContaining({
        amount: "12.5",
        tokenSymbol: "USDC",
        walletName: "Coinbase",
        l1ChainId: 11155111,
      }),
    )
    expect(trackSpy).toHaveBeenCalledWith(
      STEALTH,
      expect.objectContaining({
        amount: "12.5",
        tokenSymbol: "USDC",
        l1ChainId: 11155111,
      }),
    )
  })

  it("defaults tokenSymbol to USDC, amount to '', walletName to 'External Wallet' when opts is omitted", async () => {
    const adapter = new InMemoryStorageAdapter()
    const storage = DepositStorage.get(adapter)
    const tracker = DepositTrackingService.get({
      store: storage,
      gatewayUrl: "https://gateway.example.com",
      tokenDecimals: 6,
    })

    const upsertSpy = vi.spyOn(storage, "upsert").mockResolvedValue({} as never)
    vi.spyOn(tracker, "track").mockResolvedValue()

    await registerAwaitingFundsDeposit({
      stealthAddress: STEALTH,
      l1ChainId: 11155111,
      storage,
      tracker,
    })

    const fallback = upsertSpy.mock.calls[0]?.[2] as Record<string, unknown>
    expect(fallback.tokenSymbol).toBe("USDC")
    expect(fallback.amount).toBe("")
    expect(fallback.walletName).toBe("External Wallet")
  })
})
