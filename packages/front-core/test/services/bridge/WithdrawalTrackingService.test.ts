import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import { WithdrawalStorage } from "../../../src/core/services/bridge/WithdrawalStorage"
import { WithdrawalTrackingService } from "../../../src/core/services/bridge/WithdrawalTrackingService"

/**
 * Singleton accessor invariants. The runtime/poll/network behaviour of the
 * tracker is exercised end-to-end in mobile integration; here we only pin
 * the new options-shaped API surface introduced in Phase 2b.
 */
describe("WithdrawalTrackingService.get singleton API", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    resetSingleton(
      WithdrawalStorage as unknown as { instance: WithdrawalStorage | null },
    )
    WithdrawalTrackingService.reset()
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
  })

  afterEach(() => {
    WithdrawalTrackingService.reset()
    warnSpy.mockRestore()
  })

  it("throws when first call has no options", () => {
    expect(() => WithdrawalTrackingService.get()).toThrow(
      /First call to WithdrawalTrackingService\.get\(\) requires/,
    )
  })

  it("throws when first call is missing store", () => {
    expect(() =>
      WithdrawalTrackingService.get({
        relayerUrl: "https://relayer.example.com",
      } as unknown as Parameters<typeof WithdrawalTrackingService.get>[0]),
    ).toThrow(/store \(required\)/)
  })

  it("throws when first call has empty relayerUrl", () => {
    const store = WithdrawalStorage.get(new InMemoryStorageAdapter())
    expect(() =>
      WithdrawalTrackingService.get({ store, relayerUrl: "" }),
    ).toThrow(/relayerUrl/)
  })

  it("seeds successfully with valid options and returns the same instance on subsequent no-arg calls", () => {
    const store = WithdrawalStorage.get(new InMemoryStorageAdapter())
    const first = WithdrawalTrackingService.get({
      store,
      relayerUrl: "https://relayer.example.com",
    })
    const second = WithdrawalTrackingService.get()
    expect(second).toBe(first)
  })

  it("returns the same instance when later calls pass options that match the seeded config", () => {
    const store = WithdrawalStorage.get(new InMemoryStorageAdapter())
    const first = WithdrawalTrackingService.get({
      store,
      relayerUrl: "https://relayer.example.com",
    })
    const matched = WithdrawalTrackingService.get({
      store,
      relayerUrl: "https://relayer.example.com",
    })
    expect(matched).toBe(first)
  })

  it("throws when later calls pass a different relayerUrl", () => {
    const store = WithdrawalStorage.get(new InMemoryStorageAdapter())
    WithdrawalTrackingService.get({
      store,
      relayerUrl: "https://relayer.example.com",
    })
    expect(() =>
      WithdrawalTrackingService.get({
        store,
        relayerUrl: "https://different.example.com",
      }),
    ).toThrow(/do not match the existing singleton config/)
  })

  it("reset() clears the singleton so a new options object can re-seed", () => {
    const store = WithdrawalStorage.get(new InMemoryStorageAdapter())
    const first = WithdrawalTrackingService.get({
      store,
      relayerUrl: "https://relayer.example.com",
    })
    WithdrawalTrackingService.reset()
    const second = WithdrawalTrackingService.get({
      store,
      relayerUrl: "https://different.example.com",
    })
    expect(second).not.toBe(first)
  })
})
