import { describe, expect, it, vi } from "vitest"

import {
  PosthogForwarder,
  resolvePosthogConfig,
  type PosthogConfig,
} from "../src/posthog/forwarder.js"

const config: PosthogConfig = {
  environment: "staging",
  apiKey: "phc_test",
  host: "https://ph.example",
  flushIntervalMs: 60_000,
  maxBatch: 2,
  maxQueue: 3,
}

const okFetch = () => vi.fn(async () => ({ ok: true, status: 200 }))

describe("resolvePosthogConfig", () => {
  it("is null without POSTHOG_STAGING_API_KEY — forwarding silently off", () => {
    expect(resolvePosthogConfig({} as NodeJS.ProcessEnv)).toBeNull()
  })

  it("defaults the host and strips a trailing slash", () => {
    expect(resolvePosthogConfig({ POSTHOG_STAGING_API_KEY: "k" } as NodeJS.ProcessEnv)?.host).toBe(
      "https://us.i.posthog.com",
    )
    expect(
      resolvePosthogConfig({
        POSTHOG_STAGING_API_KEY: "k",
        POSTHOG_HOST: "https://ph.example/",
      } as NodeJS.ProcessEnv)?.host,
    ).toBe("https://ph.example")
  })
})

describe("PosthogForwarder", () => {
  it("batches to /batch/ with the api key, anonymous processing, and geoip off", async () => {
    const fetchFn = okFetch()
    const forwarder = new PosthogForwarder(config, fetchFn)
    forwarder.capture({ event: "send_submitted", distinctId: "sid-1", properties: { a: 1 } })
    await forwarder.flush()

    expect(fetchFn).toHaveBeenCalledOnce()
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("https://ph.example/batch/")
    const body = JSON.parse(init.body as string)
    expect(body.api_key).toBe("phc_test")
    expect(body.batch).toEqual([
      {
        event: "send_submitted",
        distinct_id: "sid-1",
        properties: {
          a: 1,
          metrics_environment: "staging",
          $process_person_profile: false,
          $process_person_profiles: false,
          $geoip_disable: true,
        },
      },
    ])
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it("sendAcknowledged() posts outside the queue and needs PostHog's ack body", async () => {
    const fetchFn = vi.fn(async () => new Response('{"status":1}', { status: 200 }))
    const forwarder = new PosthogForwarder(config, fetchFn)
    const uuid = "64d29034-0510-4e84-89bc-30dca6bd9339"
    const events = [
      { uuid, event: "e", distinctId: "s", timestamp: "2026-09-16T10:00:00.000Z" },
      { event: "f", distinctId: "s" },
    ]
    expect(await forwarder.sendAcknowledged(events)).toBe(true)
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    const [first, second] = JSON.parse(init.body as string).batch
    expect(first).toMatchObject({ uuid, event: "e", timestamp: "2026-09-16T10:00:00.000Z" })
    expect(second).not.toHaveProperty("uuid")
    expect(forwarder.available()).toBe(config.maxQueue)
    expect(JSON.parse(init.body as string)).not.toHaveProperty("historical_migration")
    expect(init.redirect).toBe("error")

    // A backlog drain goes down PostHog's historical path.
    expect(await forwarder.sendAcknowledged(events, { historical: true })).toBe(true)
    const [, historical] = fetchFn.mock.calls[1] as unknown as [string, RequestInit]
    expect(JSON.parse(historical.body as string).historical_migration).toBe(true)

    for (const reply of [
      new Response('{"status":0}', { status: 200 }),
      new Response("<html></html>", { status: 200 }),
      new Response(null, { status: 200 }),
      new Response('{"status":1}', { status: 503 }),
    ]) {
      fetchFn.mockResolvedValueOnce(reply)
      expect(await forwarder.sendAcknowledged(events)).toBe(false)
    }
    fetchFn.mockRejectedValueOnce(new Error("network down"))
    expect(await forwarder.sendAcknowledged(events)).toBe(false)
    expect(forwarder.dropped).toBe(0)
  })

  it("queued captures still count any HTTP success as sent", async () => {
    const fetchFn = vi.fn(async () => new Response('{"status":0}', { status: 200 }))
    const forwarder = new PosthogForwarder(config, fetchFn)
    forwarder.capture({ event: "e", distinctId: "s" })
    await forwarder.flush()
    await forwarder.flush()
    expect(fetchFn).toHaveBeenCalledOnce()
    expect(forwarder.available()).toBe(config.maxQueue)
  })

  it("splits the queue into maxBatch-sized requests", async () => {
    const fetchFn = okFetch()
    const forwarder = new PosthogForwarder(config, fetchFn)
    for (let i = 0; i < 3; i++) forwarder.capture({ event: `e${i}`, distinctId: "s" })
    await forwarder.flush()
    expect(fetchFn).toHaveBeenCalledTimes(2)
  })

  it("re-queues a failed batch once, then drops it", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 503 }))
    const reportDrop = vi.fn()
    const forwarder = new PosthogForwarder(config, fetchFn, reportDrop)
    forwarder.capture({ event: "e", distinctId: "s" })
    await forwarder.flush() // fails, re-queued
    expect(forwarder.dropped).toBe(0)
    await forwarder.flush() // fails again, dropped
    expect(forwarder.dropped).toBe(1)
    expect(reportDrop).toHaveBeenCalledWith(1, "retry_exhausted")
    await forwarder.flush()
    expect(fetchFn).toHaveBeenCalledTimes(2)
  })

  it("drops the oldest event when the queue is full and never throws on fetch failure", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error("network down")
    })
    const reportDrop = vi.fn()
    const forwarder = new PosthogForwarder(config, fetchFn, reportDrop)
    for (let i = 0; i < 5; i++) forwarder.capture({ event: `e${i}`, distinctId: "s" })
    expect(forwarder.dropped).toBe(2)
    expect(reportDrop).toHaveBeenNthCalledWith(1, 1, "queue_full")
    expect(reportDrop).toHaveBeenNthCalledWith(2, 1, "queue_full")
    await expect(forwarder.flush()).resolves.toBeUndefined()
  })

  it("reports free room for bulk producers", () => {
    const forwarder = new PosthogForwarder(config, okFetch())
    expect(forwarder.available()).toBe(3)
    forwarder.capture({ event: "e", distinctId: "s" })
    expect(forwarder.available()).toBe(2)
  })

  it("stop() settles an in-flight flush and drains the tail", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const fetchFn = vi.fn(async () => {
      await gate
      return { ok: true, status: 200 }
    })
    const forwarder = new PosthogForwarder({ ...config, maxBatch: 1 }, fetchFn)
    forwarder.capture({ event: "e1", distinctId: "s" })
    const inflight = forwarder.flush() // blocks mid-fetch
    forwarder.capture({ event: "e2", distinctId: "s" }) // arrives during the flush
    const stopped = forwarder.stop()
    release()
    await inflight
    await stopped

    const events = fetchFn.mock.calls.flatMap((c) =>
      JSON.parse((c as unknown as [string, RequestInit])[1].body as string).batch.map(
        (e: { event: string }) => e.event,
      ),
    )
    expect(events).toEqual(["e1", "e2"])
  })

  it("stop() reports a failed final batch and its unsent tail instead of re-queuing", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 503 }))
    const reportDrop = vi.fn()
    const forwarder = new PosthogForwarder(config, fetchFn, reportDrop)
    for (let i = 0; i < 3; i++) forwarder.capture({ event: `e${i}`, distinctId: "s" })

    await forwarder.stop()

    expect(fetchFn).toHaveBeenCalledOnce()
    expect(forwarder.dropped).toBe(3)
    expect(forwarder.available()).toBe(3)
    expect(reportDrop).toHaveBeenCalledOnce()
    expect(reportDrop).toHaveBeenCalledWith(3, "shutdown_send_failed")
    await forwarder.flush()
    expect(fetchFn).toHaveBeenCalledOnce()
  })

  it("tryCapture rejects at capacity without evicting; capture still evicts oldest", () => {
    const forwarder = new PosthogForwarder(config, okFetch(), vi.fn())
    for (let i = 0; i < 3; i++)
      expect(forwarder.tryCapture({ event: `e${i}`, distinctId: "s" })).toBe(true)
    expect(forwarder.tryCapture({ event: "e3", distinctId: "s" })).toBe(false)
    expect(forwarder.dropped).toBe(0)
    forwarder.capture({ event: "e4", distinctId: "s" })
    expect(forwarder.dropped).toBe(1)
  })

  it("counts an in-flight batch against capacity until it settles", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const fetchFn = vi.fn(async () => {
      await gate
      return { ok: true, status: 200 }
    })
    const forwarder = new PosthogForwarder(config, fetchFn)
    forwarder.capture({ event: "e1", distinctId: "s" })
    const inflight = forwarder.flush() // e1 spliced out, mid-fetch
    // The spliced batch still occupies a slot: a failed send would re-queue it.
    expect(forwarder.available()).toBe(2)
    release()
    await inflight
    expect(forwarder.available()).toBe(3)
  })

  it("capture() overflow never evicts a pinned (cursor-tracked) entry", () => {
    const forwarder = new PosthogForwarder(config, okFetch(), vi.fn())
    expect(forwarder.tryCapture({ event: "pinned-0", distinctId: "s" })).toBe(true)
    forwarder.capture({ event: "plain-0", distinctId: "s" })
    forwarder.capture({ event: "plain-1", distinctId: "s" })
    // Full. The oldest entry is pinned; overflow must evict the oldest UNPINNED instead.
    forwarder.capture({ event: "plain-2", distinctId: "s" })
    expect(forwarder.dropped).toBe(1)
    expect(forwarder.tryCapture({ event: "pinned-x", distinctId: "s" })).toBe(false)
    // Fill the queue with pinned entries only: a new plain event drops itself.
    const all = new PosthogForwarder(config, okFetch(), vi.fn())
    for (let i = 0; i < 3; i++) all.tryCapture({ event: `p${i}`, distinctId: "s" })
    all.capture({ event: "plain", distinctId: "s" })
    expect(all.dropped).toBe(1)
    expect(all.available()).toBe(0)
  })
})
