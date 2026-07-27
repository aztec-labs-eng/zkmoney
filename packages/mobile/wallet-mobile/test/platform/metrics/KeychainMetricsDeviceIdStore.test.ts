import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
// Metrics sources imported directly (not via the frontCore shim): the shim's
// oxide exports need the vendored @oxide dest builds, which the mobile CI
// runner doesn't build for this suite.
import {
  AnonymousDeviceIdProvider,
  UsageMetricsService,
  UUID_V4_REGEX,
} from "../../../../../front-core/src/core/services/metrics"
import type { IStorageAdapter } from "../../../../../front-core/src/core/storages/adapter"
import type { ISecureKeysMetricsDeviceIdAPI } from "@obsidion/react-native-keys"

import { KeychainMetricsDeviceIdStore } from "../../../src/platform/metrics/KeychainMetricsDeviceIdStore"

/** In-memory stand-in for the native Keychain slot — tests never touch a real Keychain. */
class FakeSecureKeysBackend implements ISecureKeysMetricsDeviceIdAPI {
  value: string | null = null
  failing = false

  async storeMetricsDeviceId(value: string): Promise<void> {
    if (this.failing) throw new Error("keychain unavailable")
    this.value = value
  }

  async loadMetricsDeviceId(): Promise<string | null> {
    if (this.failing) throw new Error("keychain unavailable")
    return this.value
  }

  async deleteMetricsDeviceId(): Promise<boolean> {
    this.value = null
    return true
  }
}

class InMemoryStorage implements IStorageAdapter {
  private data = new Map<string, string>()
  async getItem(key: string) {
    return this.data.get(key) ?? null
  }
  async setItem(key: string, value: string) {
    this.data.set(key, value)
  }
  async removeItem(key: string) {
    this.data.delete(key)
  }
  async clear() {
    this.data.clear()
  }
}

const fetchMock = vi.fn()

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock)
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(new Response("{}", { status: 200 }))
})

afterEach(() => vi.unstubAllGlobals())

describe("KeychainMetricsDeviceIdStore", () => {
  it("persists a v4 UUID through the injected Keychain backend and reuses it", async () => {
    const backend = new FakeSecureKeysBackend()
    const provider = new AnonymousDeviceIdProvider(new KeychainMetricsDeviceIdStore(backend))

    const id = await provider.getId()
    expect(id).toMatch(UUID_V4_REGEX)
    expect(backend.value).toBe(id)

    // A rebuilt provider over the same backend (app relaunch) reads the same id.
    const again = await new AnonymousDeviceIdProvider(
      new KeychainMetricsDeviceIdStore(backend),
    ).getId()
    expect(again).toBe(id)
  })

  it("reset persists a different id in the Keychain backend", async () => {
    const backend = new FakeSecureKeysBackend()
    const provider = new AnonymousDeviceIdProvider(new KeychainMetricsDeviceIdStore(backend))
    const first = await provider.getId()

    const next = await provider.reset()

    expect(next).not.toBe(first)
    expect(backend.value).toBe(next)
  })

  it("a failing Keychain fails the metrics service closed: zero requests", async () => {
    const backend = new FakeSecureKeysBackend()
    backend.failing = true
    const service = new UsageMetricsService(
      {
        endpointUrl: "https://api.zk.money/anon-usage-metrics",
        environment: "mainnet",
        platform: "ios",
        osMajorVersion: "18",
        appVersion: "1.0.0",
        appBuild: "1",
      },
      {
        storage: new InMemoryStorage(),
        deviceId: new AnonymousDeviceIdProvider(new KeychainMetricsDeviceIdStore(backend)),
      },
    )
    await service.setEnabled(true)
    service.record({ name: "payment_started" })
    await service.flush()

    expect(fetchMock).not.toHaveBeenCalled()
    service.dispose()
  })

  it("delivers through the mobile adapter once the Keychain works", async () => {
    const backend = new FakeSecureKeysBackend()
    const service = new UsageMetricsService(
      {
        endpointUrl: "https://api.test.zk.money/anon-usage-metrics",
        environment: "testnet",
        platform: "ios",
        osMajorVersion: "18",
        appVersion: "1.0.0",
        appBuild: "1",
      },
      {
        storage: new InMemoryStorage(),
        deviceId: new AnonymousDeviceIdProvider(new KeychainMetricsDeviceIdStore(backend)),
      },
    )
    await service.setEnabled(true)
    service.record({ name: "payment_started" })
    await service.flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://api.test.zk.money/anon-usage-metrics")
    expect(JSON.parse(init.body).deviceId).toBe(backend.value)
    service.dispose()
  })
})
