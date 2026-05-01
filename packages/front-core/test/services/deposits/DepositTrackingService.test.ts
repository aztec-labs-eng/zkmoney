import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import { DepositStorage } from "../../../src/core/services/deposits/DepositStorage"
import { DepositTrackingService } from "../../../src/core/services/deposits/DepositTrackingService"

describe("DepositTrackingService.get singleton API", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    resetSingleton(DepositStorage as unknown as { instance: DepositStorage | null })
    DepositTrackingService.reset()
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
  })

  afterEach(() => {
    DepositTrackingService.reset()
    warnSpy.mockRestore()
  })

  it("throws when first call has no options", () => {
    expect(() => DepositTrackingService.get()).toThrow(
      /First call to DepositTrackingService\.get\(\) requires/,
    )
  })

  it("throws when first call is missing store", () => {
    expect(() =>
      DepositTrackingService.get({
        gatewayUrl: "https://gateway.example.com",
        tokenDecimals: 6,
      } as unknown as Parameters<typeof DepositTrackingService.get>[0]),
    ).toThrow(/store \(required\)/)
  })

  it("throws when first call has empty gatewayUrl", () => {
    const store = DepositStorage.get(new InMemoryStorageAdapter())
    expect(() =>
      DepositTrackingService.get({ store, gatewayUrl: "", tokenDecimals: 6 }),
    ).toThrow(/gatewayUrl/)
  })

  it("throws when first call has non-integer tokenDecimals", () => {
    const store = DepositStorage.get(new InMemoryStorageAdapter())
    expect(() =>
      DepositTrackingService.get({
        store,
        gatewayUrl: "https://gateway.example.com",
        tokenDecimals: 6.5 as unknown as number,
      }),
    ).toThrow(/tokenDecimals/)
  })

  it("throws when first call has negative tokenDecimals", () => {
    const store = DepositStorage.get(new InMemoryStorageAdapter())
    expect(() =>
      DepositTrackingService.get({
        store,
        gatewayUrl: "https://gateway.example.com",
        tokenDecimals: -1,
      }),
    ).toThrow(/tokenDecimals/)
  })

  it("seeds successfully and returns same instance on subsequent no-arg calls", () => {
    const store = DepositStorage.get(new InMemoryStorageAdapter())
    const first = DepositTrackingService.get({
      store,
      gatewayUrl: "https://gateway.example.com",
      tokenDecimals: 6,
    })
    const second = DepositTrackingService.get()
    expect(second).toBe(first)
  })

  it("returns same instance when later calls pass options that match seeded config", () => {
    const store = DepositStorage.get(new InMemoryStorageAdapter())
    const first = DepositTrackingService.get({
      store,
      gatewayUrl: "https://gateway.example.com",
      tokenDecimals: 6,
    })
    const matched = DepositTrackingService.get({
      store,
      gatewayUrl: "https://gateway.example.com",
      tokenDecimals: 6,
    })
    expect(matched).toBe(first)
  })

  it("throws when later calls pass a different gatewayUrl", () => {
    const store = DepositStorage.get(new InMemoryStorageAdapter())
    DepositTrackingService.get({
      store,
      gatewayUrl: "https://gateway.example.com",
      tokenDecimals: 6,
    })
    expect(() =>
      DepositTrackingService.get({
        store,
        gatewayUrl: "https://different.example.com",
        tokenDecimals: 6,
      }),
    ).toThrow(/do not match the existing singleton config/)
  })

  it("throws when later calls pass a different tokenDecimals", () => {
    const store = DepositStorage.get(new InMemoryStorageAdapter())
    DepositTrackingService.get({
      store,
      gatewayUrl: "https://gateway.example.com",
      tokenDecimals: 6,
    })
    expect(() =>
      DepositTrackingService.get({
        store,
        gatewayUrl: "https://gateway.example.com",
        tokenDecimals: 18,
      }),
    ).toThrow(/do not match the existing singleton config/)
  })

  it("reset() clears the singleton so a new options object can re-seed", () => {
    const store = DepositStorage.get(new InMemoryStorageAdapter())
    const first = DepositTrackingService.get({
      store,
      gatewayUrl: "https://gateway.example.com",
      tokenDecimals: 6,
    })
    DepositTrackingService.reset()
    const second = DepositTrackingService.get({
      store,
      gatewayUrl: "https://different.example.com",
      tokenDecimals: 18,
    })
    expect(second).not.toBe(first)
  })
})
