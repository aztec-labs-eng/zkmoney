import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AnonymousDeviceIdProvider } from "../../../src/core/services/metrics/AnonymousDeviceId"
import {
  METRICS_EVENT_TTL_MS,
  METRICS_MAX_QUEUE_EVENTS,
  METRICS_SESSION_IDLE_MS,
  UsageMetricsService,
} from "../../../src/core/services/metrics/UsageMetricsService"
import {
  METRICS_ENABLED_STORAGE_KEY,
  METRICS_QUEUE_STORAGE_KEY,
} from "../../../src/core/services/metrics/types"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { FakeSecureIdStore, jsonResponse, makeUuidSequence } from "./helpers"

const fetchMock = vi.fn()

let fakeNow = 1_750_000_000_000

function makeService(opts?: {
  storage?: InMemoryStorageAdapter
  idStore?: FakeSecureIdStore
  endpointUrl?: string | null
}) {
  const storage = opts?.storage ?? new InMemoryStorageAdapter()
  const idStore = opts?.idStore ?? new FakeSecureIdStore()
  const service = new UsageMetricsService(
    {
      endpointUrl:
        opts?.endpointUrl === undefined
          ? "https://api.zk.money/anon-usage-metrics"
          : opts.endpointUrl,
      environment: "mainnet",
      platform: "ios",
      osMajorVersion: "18",
      appVersion: "1.2.3",
      appBuild: "456",
    },
    {
      storage,
      deviceId: new AnonymousDeviceIdProvider(idStore),
      now: () => fakeNow,
      newId: makeUuidSequence(),
    },
  )
  return { service, storage, idStore }
}

async function queuedEvents(storage: InMemoryStorageAdapter) {
  const raw = await storage.getItem(METRICS_QUEUE_STORAGE_KEY)
  return raw ? (JSON.parse(raw) as { name: string; occurredAt: number }[]) : null
}

beforeEach(() => {
  fakeNow = 1_750_000_000_000
  vi.stubGlobal("fetch", fetchMock)
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(jsonResponse(200))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("settings", () => {
  it("defaults to off for a fresh installation", async () => {
    const { service } = makeService()
    expect(await service.isEnabled()).toBe(false)
    service.dispose()
  })

  it("defaults to off for a migrated installation with unrelated persisted state", async () => {
    const storage = new InMemoryStorageAdapter()
    await storage.setItem("obsidion_accounts", "[]")
    await storage.setItem("obsidion_network", "{}")
    const { service } = makeService({ storage })
    expect(await service.isEnabled()).toBe(false)
    service.dispose()
  })

  it("persists the toggle across service reconstruction", async () => {
    const storage = new InMemoryStorageAdapter()
    const a = makeService({ storage })
    await a.service.setEnabled(true)
    a.service.dispose()

    const b = makeService({ storage })
    expect(await b.service.isEnabled()).toBe(true)
    expect(await storage.getItem(METRICS_ENABLED_STORAGE_KEY)).toBe("true")
    b.service.dispose()
  })

  it("disabling stops collection immediately and deletes queued events", async () => {
    const { service, storage } = makeService()
    await service.setEnabled(true)
    service.record({ name: "payment_started" })
    await service.flush().catch(() => {})
    fetchMock.mockClear()
    fetchMock.mockResolvedValue(jsonResponse(200))
    service.record({ name: "payment_submitted" })
    // Queue has content, now disable before any further delivery.
    await service.setEnabled(false)

    expect(await storage.getItem(METRICS_QUEUE_STORAGE_KEY)).toBeNull()
    service.record({ name: "payment_completed" })
    await service.flush()
    expect(fetchMock).not.toHaveBeenCalled()
    service.dispose()
  })

  it("disabling does not reset the anonymous device identifier", async () => {
    const { service, idStore } = makeService()
    await service.setEnabled(true)
    service.record({ name: "app_active" })
    await service.flush()
    const idBefore = idStore.value
    expect(idBefore).toBeTruthy()

    await service.setEnabled(false)

    expect(idStore.value).toBe(idBefore)
    service.dispose()
  })

  it("does not emit an event recording that metrics were enabled or disabled", async () => {
    const { service } = makeService()
    await service.setEnabled(true)
    service.record({ name: "app_active" })
    await service.flush()
    await service.setEnabled(false)
    await service.setEnabled(true)
    service.record({ name: "app_active" })
    await service.flush()

    const names = fetchMock.mock.calls.flatMap(
      (c) => JSON.parse(c[1].body).events.map((e: { name: string }) => e.name) as string[],
    )
    expect(names.every((n) => n === "app_active")).toBe(true)
    service.dispose()
  })
})

describe("identifier reset via the service", () => {
  it("reset clears queued events, rotates session and flow ids, and subsequent events use only the new id", async () => {
    const { service, storage, idStore } = makeService()
    await service.setEnabled(true)
    service.record({ name: "payment_started" })
    await Promise.resolve()
    const oldId = await new AnonymousDeviceIdProvider(idStore).getId()

    await service.resetAnonymousDeviceId()

    expect(idStore.value).not.toBe(oldId)
    expect(await storage.getItem(METRICS_QUEUE_STORAGE_KEY)).toBeNull()

    service.record({ name: "payment_started" })
    await service.flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.deviceId).toBe(idStore.value)
    expect(body.deviceId).not.toBe(oldId)
    expect(JSON.stringify(body)).not.toContain(oldId)
    service.dispose()
  })

  it("reset while metrics are disabled works locally and makes no network request", async () => {
    const { service, idStore } = makeService()
    const before = await new AnonymousDeviceIdProvider(idStore).getId()

    await service.resetAnonymousDeviceId()

    expect(idStore.value).not.toBe(before)
    expect(idStore.value).toMatch(/^[0-9a-f-]{36}$/)
    expect(fetchMock).not.toHaveBeenCalled()
    service.dispose()
  })

  it("reset propagates secure-store failure to the caller", async () => {
    const { service, idStore } = makeService()
    idStore.failWrites = true
    await expect(service.resetAnonymousDeviceId()).rejects.toThrow()
    service.dispose()
  })
})

describe("queueing, sessions, and lifecycle", () => {
  it("bounds the queue and keeps the newest events", async () => {
    const { service, storage } = makeService({ endpointUrl: null })
    await service.setEnabled(true)
    for (let i = 0; i < METRICS_MAX_QUEUE_EVENTS + 20; i++) {
      service.record({ name: "payment_started" })
    }
    await service.flush()

    const queued = await queuedEvents(storage)
    expect(queued).toHaveLength(METRICS_MAX_QUEUE_EVENTS)
    service.dispose()
  })

  it("expires events older than the TTL instead of delivering them", async () => {
    const { service, storage } = makeService()
    await service.setEnabled(true)
    service.record({ name: "funding_started" })
    await Promise.resolve()

    fakeNow += METRICS_EVENT_TTL_MS + 1
    await service.flush()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(await queuedEvents(storage)).toEqual([])
    service.dispose()
  })

  it("restores the persisted queue after a restart and delivers it", async () => {
    const storage = new InMemoryStorageAdapter()
    const idStore = new FakeSecureIdStore()
    const a = makeService({ storage, idStore, endpointUrl: null })
    await a.service.setEnabled(true)
    a.service.record({ name: "paylink_created", flavor: "email" })
    await a.service.flush()
    a.service.dispose()
    expect(fetchMock).not.toHaveBeenCalled()

    const b = makeService({ storage, idStore })
    await b.service.flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const names = JSON.parse(fetchMock.mock.calls[0][1].body).events.map(
      (e: { name: string }) => e.name,
    )
    expect(names).toContain("paylink_created")
    b.service.dispose()
  })

  it("emits one app_active per session, not per record call", async () => {
    const { service, storage } = makeService({ endpointUrl: null })
    await service.setEnabled(true)
    service.record({ name: "payment_started" })
    service.record({ name: "payment_completed" })
    service.record({ name: "app_active" })
    await service.flush()

    const names = (await queuedEvents(storage))?.map((e) => e.name)
    expect(names?.filter((n) => n === "app_active")).toHaveLength(1)
    service.dispose()
  })

  it("session rotation produces distinct session ids in delivered batches", async () => {
    const { service } = makeService()
    await service.setEnabled(true)
    service.record({ name: "payment_started" })
    await service.flush()
    fakeNow += METRICS_SESSION_IDLE_MS + 1
    service.record({ name: "payment_started" })
    await service.flush()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const first = JSON.parse(fetchMock.mock.calls[0][1].body).events[0].sessionId
    const second = JSON.parse(fetchMock.mock.calls[1][1].body).events[0].sessionId
    expect(first).not.toBe(second)
    service.dispose()
  })

  it("record and flush never throw even when storage fails", async () => {
    const storage = new InMemoryStorageAdapter()
    const { service } = makeService({ storage })
    await service.setEnabled(true)
    vi.spyOn(storage, "setItem").mockRejectedValue(new Error("disk full"))
    vi.spyOn(storage, "getItem").mockRejectedValue(new Error("disk broken"))

    expect(() => service.record({ name: "payment_started" })).not.toThrow()
    await expect(service.flush()).resolves.toBeUndefined()
    service.dispose()
  })

  it("record never throws when fetch is entirely absent", async () => {
    vi.stubGlobal("fetch", undefined)
    const { service } = makeService()
    await service.setEnabled(true)
    expect(() => service.record({ name: "payment_started" })).not.toThrow()
    await expect(service.flush()).resolves.toBeUndefined()
    service.dispose()
  })

  it("wallet-identity churn does not touch the device identifier", async () => {
    // The service has no wallet inputs at all — assert the id store is only
    // ever written by id creation, never by event traffic.
    const { service, idStore } = makeService()
    await service.setEnabled(true)
    service.record({ name: "account_ready" })
    await service.flush()
    expect(idStore.setCalls).toBe(1)
    service.record({ name: "payment_completed" })
    await service.flush()
    expect(idStore.setCalls).toBe(1)
    service.dispose()
  })
})
