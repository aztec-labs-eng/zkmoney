import {
  ENCAPSULATED_REQUEST_OVERHEAD,
  ENCAPSULATED_RESPONSE_OVERHEAD,
  MEDIA_TYPE_REQUEST,
} from "@obsidion/ohttp"
import { afterEach, describe, expect, it, vi } from "vitest"
import { LATENCY_BUCKETS_MS, MinuteLog, bucketBytes, type GatewayEvent } from "../src/log.js"
import {
  MINUTE_START,
  post,
  request,
  send,
  startGateway,
  startUpstream,
  target,
} from "./support.js"

const BASE = { level: "info", service: "ohttp-gateway", environment: "test", event: "ohttp.minute" }

describe("MinuteLog", () => {
  it("writes one line per target once the minute ends, with counts, buckets and percentiles", () => {
    let now = MINUTE_START + 5_000
    const lines: string[] = []
    const log = new MinuteLog(
      "test",
      (line) => lines.push(line),
      () => now,
    )
    const event = (e: Partial<GatewayEvent>): GatewayEvent => ({
      target: "node",
      outcome: "ok",
      status: 200,
      requestBytes: 1117,
      responseBytes: 1053,
      latencyMs: 40,
      ...e,
    })
    for (let i = 0; i < 18; i++) log.record(event({}))
    log.record(event({ outcome: "timeout", status: 504, latencyMs: 30_123 }))
    log.record(event({ status: 429, latencyMs: 777 }))
    log.record(event({ target: "none", outcome: "keyRejected", status: 400, responseBytes: 0 }))
    expect(lines).toEqual([])

    now = MINUTE_START + 61_000
    log.flushDue()
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([
      {
        ...BASE,
        timestamp: "2026-11-10T12:34:00.000Z",
        target: "node",
        requests: 20,
        status2xx: 18,
        status4xx: 1,
        status5xx: 1,
        ok: 19,
        timeout: 1,
        requestBytes: 32768,
        responseBytes: 32768,
        latencyP50Ms: 50,
        latencyP95Ms: 1000,
      },
      {
        ...BASE,
        timestamp: "2026-11-10T12:34:00.000Z",
        target: "none",
        requests: 1,
        status2xx: 0,
        status4xx: 1,
        status5xx: 0,
        keyRejected: 1,
        requestBytes: 2048,
        responseBytes: 0,
        latencyP50Ms: 50,
        latencyP95Ms: 50,
      },
    ])
    expect(lines.join("\n")).not.toMatch(/1117|1053|30123|777/)
  })
})

describe("MinuteLog's timer", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("writes a minute at a random time in the next minute, never on a request", () => {
    vi.useFakeTimers({ now: MINUTE_START + 5_000 })
    const written: [number, string][] = []
    const log = new MinuteLog(
      "test",
      (line) => written.push([Date.now(), (JSON.parse(line) as { timestamp: string }).timestamp]),
      () => Date.now(),
      () => 0.5,
    )
    const event: GatewayEvent = {
      target: "node",
      outcome: "ok",
      status: 200,
      requestBytes: 1024,
      responseBytes: 1024,
      latencyMs: 40,
    }
    log.start()
    log.record(event)
    vi.advanceTimersByTime(55_200)
    log.record(event)
    expect(written).toEqual([])

    vi.advanceTimersByTime(29_799)
    expect(written).toEqual([])
    vi.advanceTimersByTime(1)
    expect(written).toEqual([[MINUTE_START + 90_000, "2026-11-10T12:34:00.000Z"]])
    vi.advanceTimersByTime(60_000)
    expect(written.at(-1)).toEqual([MINUTE_START + 150_000, "2026-11-10T12:35:00.000Z"])
    log.stop()
  })
})

describe("the gateway's log", () => {
  it("holds only per-minute aggregates: no path, id, body, method or one request's numbers", async () => {
    const upstream = await startUpstream((_req, res) => res.end('{"result":"0xsecretresult"}'))
    const gateway = await startGateway([
      target("account", upstream.origin, {
        routes: [{ method: "POST", path: "/domain/[a-z0-9]+" }],
      }),
    ])
    const account = "https://account.example"
    await send(gateway, request(account, { path: "/domain/deadbeef1234" }))
    await send(gateway, request(account, { path: "/other/cafe5678" }))
    await send(gateway, request("https://unknown.example", { path: "/x/feed9abc" }))
    await post(gateway, Uint8Array.of(1, 2, 3))
    const text = await fetch(`${gateway.url}/gateway`, { method: "POST", body: "x" })
    expect(text.status).toBe(415)
    expect(gateway.logs).toEqual([])

    gateway.log.flush()
    const lines = gateway.logs.map((l) => JSON.parse(l) as Record<string, unknown>)
    const sealedRequest = 1024 + ENCAPSULATED_REQUEST_OVERHEAD
    const sealedResponse = 1024 + ENCAPSULATED_RESPONSE_OVERHEAD
    const latency = (line: Record<string, unknown>) => {
      const { latencyP50Ms, latencyP95Ms, ...rest } = line
      expect(LATENCY_BUCKETS_MS).toContain(latencyP50Ms)
      expect(LATENCY_BUCKETS_MS).toContain(latencyP95Ms)
      return rest
    }
    expect(lines.map(latency)).toEqual([
      {
        ...BASE,
        timestamp: "2026-11-10T12:34:00.000Z",
        target: "account",
        requests: 2,
        status2xx: 1,
        status4xx: 1,
        status5xx: 0,
        ok: 1,
        notAllowed: 1,
        requestBytes: bucketBytes(2 * sealedRequest),
        responseBytes: bucketBytes(2 * sealedResponse),
      },
      {
        ...BASE,
        timestamp: "2026-11-10T12:34:00.000Z",
        target: "none",
        requests: 3,
        status2xx: 0,
        status4xx: 3,
        status5xx: 0,
        notAllowed: 1,
        undecryptable: 1,
        unsupportedMedia: 1,
        requestBytes: bucketBytes(sealedRequest + 3),
        responseBytes: bucketBytes(sealedResponse),
      },
    ])
    const all = gateway.logs.join("\n")
    for (const leak of [
      "deadbeef",
      "cafe5678",
      "feed9abc",
      "4242",
      "secretresult",
      "POST",
      "unknown.example",
      MEDIA_TYPE_REQUEST,
    ]) {
      expect(all).not.toContain(leak)
    }
  })
})
