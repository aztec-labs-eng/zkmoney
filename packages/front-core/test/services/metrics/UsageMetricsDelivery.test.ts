import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Network, usageMetricsUrlForNetwork } from "@obsidion/core/constants"

import { AnonymousDeviceIdProvider } from "../../../src/core/services/metrics/AnonymousDeviceId"
import { NoopUsageMetricsService } from "../../../src/core/services/metrics/NoopUsageMetricsService"
import { usageMetricsBatchSchema } from "../../../src/core/services/metrics/schema"
import {
  METRICS_RETRY_BASE_MS,
  UsageMetricsService,
} from "../../../src/core/services/metrics/UsageMetricsService"
import { METRICS_QUEUE_STORAGE_KEY } from "../../../src/core/services/metrics/types"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { FakeSecureIdStore, jsonResponse, makeUuidSequence } from "./helpers"

const PROD_URL = "https://api.zk.money/anon-usage-metrics"
const STAGING_URL = "https://api.test.zk.money/anon-usage-metrics"

// Canary values that must never appear in any request. They stand in for the
// sensitive context a wallet flow would have in scope around a metrics call.
const SENSITIVE_FIXTURES = [
  "0x2ff139c837e2ad9b4c826c9d31dbd54e5c837e2ad9b4c826c9d31dbd54e5c800", // wallet address
  "0xdeadbeefcafe0000000000000000000000000000000000000000000000000001", // tx hash
  "alice@example.com", // contact
  "https://paylink.zk.money/claim#secretpart", // paylink URL
  "1234.56", // amount
]

// The fetch stub is the HTTP transport boundary: nothing below it runs, and
// asserting on its calls inspects the exact outgoing request.
const fetchMock = vi.fn()

function makeService(opts?: {
  endpointUrl?: string | null
  environment?: "mainnet" | "testnet" | "sandbox"
  storage?: InMemoryStorageAdapter
  idStore?: FakeSecureIdStore
  now?: () => number
  newId?: () => string
}) {
  const storage = opts?.storage ?? new InMemoryStorageAdapter()
  const idStore = opts?.idStore ?? new FakeSecureIdStore()
  const service = new UsageMetricsService(
    {
      endpointUrl: opts?.endpointUrl === undefined ? PROD_URL : opts.endpointUrl,
      environment: opts?.environment ?? "mainnet",
      platform: "ios",
      osMajorVersion: "18",
      appVersion: "1.2.3",
      appBuild: "456",
    },
    {
      storage,
      deviceId: new AnonymousDeviceIdProvider(idStore),
      now: opts?.now,
      newId: opts?.newId,
    },
  )
  return { service, storage, idStore }
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock)
  fetchMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("endpoint selection", () => {
  it("core maps production to exactly the prod URL and staging to exactly the test URL", () => {
    expect(usageMetricsUrlForNetwork(Network.MAINNET)).toBe(PROD_URL)
    expect(usageMetricsUrlForNetwork(Network.TESTNET)).toBe(STAGING_URL)
    expect(usageMetricsUrlForNetwork(Network.SANDBOX)).toBeNull()
  })
})

describe("intercepted delivery (full pipeline)", () => {
  it("delivers a representative product event end-to-end: enable → id → queue → serialize → POST → ack", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200))
    const { service, storage, idStore } = makeService()

    await service.setEnabled(true)
    service.record({ name: "payment_started" })
    service.record({ name: "payment_completed" })
    await service.flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]

    // Endpoint + method + safe headers only.
    expect(url).toBe(PROD_URL)
    expect(init.method).toBe("POST")
    expect(init.headers).toEqual({ "Content-Type": "application/json" })
    expect(init.credentials).toBe("omit")

    // No wallet-authenticating request context.
    const headerNames = Object.keys(init.headers).map((h) => h.toLowerCase())
    for (const banned of ["authorization", "cookie", "x-app-attest-assertion", "x-account"]) {
      expect(headerNames).not.toContain(banned)
    }

    // Body conforms to the wire schema and carries the persisted device UUID.
    const body = JSON.parse(init.body)
    expect(usageMetricsBatchSchema.safeParse(body).success).toBe(true)
    expect(body.deviceId).toBe(idStore.value)
    expect(body.environment).toBe("mainnet")
    expect(body.appVersion).toBe("1.2.3")
    expect(body.appBuild).toBe("456")
    expect(body.platform).toBe("ios")
    expect(body.osMajorVersion).toBe("18")

    // app_active is emitted once for the new session, then the two payment events.
    expect(body.events.map((e: { name: string }) => e.name)).toEqual([
      "app_active",
      "payment_started",
      "payment_completed",
    ])
    for (const event of body.events) {
      expect(event.eventId).toMatch(/^[0-9a-f-]{36}$/)
      expect(new Date(event.occurredAt).toISOString()).toBe(event.occurredAt)
    }
    // payment_started/completed share one flow id; app_active has none.
    expect(body.events[1].flowId).toBeDefined()
    expect(body.events[2].flowId).toBe(body.events[1].flowId)
    expect(body.events[0].flowId).toBeUndefined()

    // Successful response removes acknowledged events.
    expect(JSON.parse((await storage.getItem(METRICS_QUEUE_STORAGE_KEY)) ?? "null")).toEqual([])
    await service.flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    service.dispose()
  })

  it("staging environment posts to exactly the staging URL", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200))
    const { service } = makeService({ endpointUrl: STAGING_URL, environment: "testnet" })
    await service.setEnabled(true)
    service.record({ name: "onboarding_started" })
    await service.flush()

    expect(fetchMock.mock.calls[0][0]).toBe(STAGING_URL)
    service.dispose()
  })

  it("only allowlisted properties are included and sensitive fixtures appear nowhere", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200))
    const { service } = makeService()
    await service.setEnabled(true)
    service.record({ name: "funding_route_selected", route: "wallet_deposit" })
    service.record({ name: "payment_failed", reason: "network" })
    service.record({ name: "paylink_created", flavor: "direct" })
    await service.flush()

    const [url, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(init.body)
    const byName = Object.fromEntries(
      body.events.map((e: { name: string; props: object }) => [e.name, e.props]),
    )
    expect(byName["funding_route_selected"]).toEqual({ route: "wallet_deposit" })
    expect(byName["payment_failed"]).toEqual({ reason: "network" })
    expect(byName["paylink_created"]).toEqual({ flavor: "direct" })

    const wholeRequest = url + JSON.stringify(init.headers) + init.body
    for (const canary of SENSITIVE_FIXTURES) {
      expect(wholeRequest).not.toContain(canary)
    }
    service.dispose()
  })

  it("a retryable response retains events, backs off, and redelivers the same event ids", async () => {
    vi.useFakeTimers()
    fetchMock.mockResolvedValueOnce(jsonResponse(500))
    const { service } = makeService({ newId: makeUuidSequence() })
    await service.setEnabled(true)
    service.record({ name: "payment_submitted" })
    await service.flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const firstIds = JSON.parse(fetchMock.mock.calls[0][1].body).events.map(
      (e: { eventId: string }) => e.eventId,
    )

    // No immediate re-attempt inside the backoff window.
    fetchMock.mockResolvedValue(jsonResponse(200))
    await service.flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // The scheduled retry fires after the backoff and preserves event ids.
    await vi.advanceTimersByTimeAsync(METRICS_RETRY_BASE_MS + 1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryIds = JSON.parse(fetchMock.mock.calls[1][1].body).events.map(
      (e: { eventId: string }) => e.eventId,
    )
    expect(retryIds).toEqual(firstIds)
    service.dispose()
  })

  it("HTTP 429 is retryable", async () => {
    vi.useFakeTimers()
    fetchMock.mockResolvedValueOnce(jsonResponse(429))
    const { service } = makeService()
    await service.setEnabled(true)
    service.record({ name: "app_active" })
    await service.flush()
    fetchMock.mockResolvedValue(jsonResponse(200))
    await vi.advanceTimersByTimeAsync(METRICS_RETRY_BASE_MS + 1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    service.dispose()
  })

  it("a network error retains events for a later retry", async () => {
    vi.useFakeTimers()
    fetchMock.mockRejectedValueOnce(new Error("offline"))
    const { service, storage } = makeService()
    await service.setEnabled(true)
    service.record({ name: "funding_started" })
    await service.flush()

    const queued = JSON.parse((await storage.getItem(METRICS_QUEUE_STORAGE_KEY)) ?? "[]")
    expect(queued.length).toBeGreaterThan(0)

    fetchMock.mockResolvedValue(jsonResponse(200))
    await vi.advanceTimersByTimeAsync(METRICS_RETRY_BASE_MS + 1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse((await storage.getItem(METRICS_QUEUE_STORAGE_KEY)) ?? "null")).toEqual([])
    service.dispose()
  })

  it("a permanent rejection drops the batch and does not retry", async () => {
    vi.useFakeTimers()
    fetchMock.mockResolvedValueOnce(jsonResponse(400))
    const { service, storage } = makeService()
    await service.setEnabled(true)
    service.record({ name: "app_active" })
    await service.flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse((await storage.getItem(METRICS_QUEUE_STORAGE_KEY)) ?? "null")).toEqual([])
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    service.dispose()
  })
})

describe("negative paths: zero requests", () => {
  it("while metrics are disabled, nothing is queued, persisted, or sent", async () => {
    const storage = new InMemoryStorageAdapter()
    const setItemSpy = vi.spyOn(storage, "setItem")
    const { service } = makeService({ storage })

    service.record({ name: "payment_started" })
    service.record({ name: "payment_completed" })
    await service.flush()
    service.notifyAppForeground()
    service.notifyAppBackground()
    await service.flush()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(setItemSpy).not.toHaveBeenCalled()
    expect(await storage.getItem(METRICS_QUEUE_STORAGE_KEY)).toBeNull()
    service.dispose()
  })

  it("when the secure identifier cannot be read, delivery fails closed", async () => {
    const idStore = new FakeSecureIdStore()
    idStore.failReads = true
    const { service } = makeService({ idStore })
    await service.setEnabled(true)
    service.record({ name: "payment_started" })
    await service.flush()

    expect(fetchMock).not.toHaveBeenCalled()
    service.dispose()
  })

  it("when the secure identifier cannot be created, delivery fails closed", async () => {
    const idStore = new FakeSecureIdStore()
    idStore.failWrites = true
    const { service } = makeService({ idStore })
    await service.setEnabled(true)
    service.record({ name: "payment_started" })
    await service.flush()

    expect(fetchMock).not.toHaveBeenCalled()
    service.dispose()
  })

  it("the no-op implementation never performs requests", async () => {
    const noop = new NoopUsageMetricsService()
    await noop.setEnabled()
    noop.record()
    await noop.flush()
    noop.notifyAppForeground()
    noop.notifyAppBackground()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(await noop.isEnabled()).toBe(false)
  })

  it("a null endpoint (sandbox / local dev) never performs requests even when enabled", async () => {
    const { service } = makeService({ endpointUrl: null, environment: "sandbox" })
    await service.setEnabled(true)
    service.record({ name: "payment_started" })
    await service.flush()

    expect(fetchMock).not.toHaveBeenCalled()
    service.dispose()
  })
})
