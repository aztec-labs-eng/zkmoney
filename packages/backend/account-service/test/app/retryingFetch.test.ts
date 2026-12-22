import { describe, expect, it, vi } from "vitest"
import { createRetryingFetch } from "../../src/retryingFetch.js"

function harness(responses: Array<() => Response | Error>) {
  const waits: number[] = []
  let calls = 0
  const fetchImpl = (async () => {
    const next = responses[Math.min(calls, responses.length - 1)]()
    calls++
    if (next instanceof Error) throw next
    return next
  }) as unknown as typeof fetch

  const fetchFn = createRetryingFetch({
    fetchImpl,
    sleep: async (ms) => {
      waits.push(ms)
    },
  })
  return { fetchFn, waits, callCount: () => calls }
}

const ok =
  (body: unknown = { ok: true }) =>
  () =>
    new Response(JSON.stringify(body), { status: 200 })
const status = (code: number, headers?: Record<string, string>) => () =>
  new Response("upstream", { status: code, headers })
const fails = (message: string) => () => new Error(message)

describe("createRetryingFetch — what it retries", () => {
  it("retries a 503 up to three attempts, then returns the last response with its body intact", async () => {
    const { fetchFn, callCount } = harness([status(503)])

    const response = await fetchFn("https://example.test/doc")

    expect(callCount()).toBe(3)
    expect(response.status).toBe(503)
    await expect(response.text()).resolves.toBe("upstream")
  })

  it.each([500, 501, 599])("retries %i, not just the common 5xx", async (code) => {
    const { fetchFn, callCount } = harness([status(code)])

    await fetchFn("https://example.test/doc")

    expect(callCount()).toBe(3)
  })

  it("retries a network error and succeeds on a later attempt", async () => {
    const { fetchFn, callCount } = harness([fails("ECONNRESET"), ok()])

    const response = await fetchFn("https://example.test/doc")

    expect(callCount()).toBe(2)
    await expect(response.json()).resolves.toEqual({ ok: true })
  })

  it("throws the last network error when every attempt fails", async () => {
    const { fetchFn, callCount } = harness([fails("ECONNRESET")])

    await expect(fetchFn("https://example.test/doc")).rejects.toThrow("ECONNRESET")
    expect(callCount()).toBe(3)
  })

  it("backs off exponentially from 250ms", async () => {
    const { fetchFn, waits } = harness([status(503)])

    await fetchFn("https://example.test/doc")

    expect(waits).toEqual([250, 500])
  })
})

describe("createRetryingFetch — what it must not retry", () => {
  it.each([400, 408, 425])("returns %i after exactly one attempt", async (code) => {
    const { fetchFn, callCount } = harness([status(code)])

    const response = await fetchFn("https://example.test/doc")

    expect(response.status).toBe(code)
    expect(callCount()).toBe(1)
  })
})

describe("createRetryingFetch — Retry-After", () => {
  it("honours delta-seconds within the cap in preference to the backoff", async () => {
    const { fetchFn, waits } = harness([status(429, { "retry-after": "2" })])

    await fetchFn("https://example.test/doc")

    expect(waits[0]).toBe(2000)
  })

  it.each([
    ["over the cap", "3600"],
    ["an HTTP-date", "Wed, 21 Oct 2026 07:28:00 GMT"],
    ["negative", "-5"],
    ["non-numeric", "soon"],
  ])("falls back to the computed backoff when Retry-After is %s", async (_label, header) => {
    const { fetchFn, waits } = harness([status(429, { "retry-after": header })])

    await fetchFn("https://example.test/doc")

    expect(waits[0]).toBe(250)
    expect(waits.every((w) => w <= 500)).toBe(true)
  })
})

describe("createRetryingFetch — body-forbidden statuses", () => {
  it.each([204, 205, 304])("returns %i instead of throwing on reconstruction", async (code) => {
    const { fetchFn, callCount } = harness([() => new Response(null, { status: code })])

    const response = await fetchFn("https://example.test/doc")

    expect(response.status).toBe(code)
    expect(callCount()).toBe(1)
  })
})

describe("createRetryingFetch — the caller's signal", () => {
  it("stops retrying once the caller aborts, rather than outliving its deadline", async () => {
    const controller = new AbortController()
    let calls = 0
    const fetchImpl = (async () => {
      calls++
      controller.abort(new Error("caller deadline"))
      return new Response("upstream", { status: 503 })
    }) as unknown as typeof fetch

    const fetchFn = createRetryingFetch({ fetchImpl, sleep: async () => {} })

    await expect(
      fetchFn("https://example.test/doc", { signal: controller.signal }),
    ).rejects.toThrow("caller deadline")
    expect(calls).toBe(1)
  })

  it("rejects during backoff rather than waiting it out", async () => {
    const controller = new AbortController()
    const fetchImpl = (async () =>
      new Response("upstream", { status: 503 })) as unknown as typeof fetch
    const fetchFn = createRetryingFetch({ fetchImpl })

    const pending = fetchFn("https://example.test/doc", { signal: controller.signal })
    setTimeout(() => controller.abort(new Error("caller deadline")), 10)

    await expect(pending).rejects.toThrow("caller deadline")
  })
})

describe("createRetryingFetch — the attempt covers the body", () => {
  it("retries when headers arrive but the body then fails", async () => {
    const stalling = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("body stalled"))
          },
        }),
        { status: 200 },
      )

    let calls = 0
    const fetchImpl = (async () => {
      calls++
      return calls === 1 ? stalling() : ok()()
    }) as unknown as typeof fetch

    const fetchFn = createRetryingFetch({ fetchImpl, sleep: async () => {} })
    const response = await fetchFn("https://example.test/doc")

    expect(calls).toBe(2)
    await expect(response.json()).resolves.toEqual({ ok: true })
  })

  it("aborts an attempt that exceeds the per-attempt timeout", async () => {
    vi.useFakeTimers()
    try {
      const fetchImpl = ((_input: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
        })) as unknown as typeof fetch

      const fetchFn = createRetryingFetch({ fetchImpl, sleep: async () => {} })
      const pending = fetchFn("https://example.test/doc")
      const assertion = expect(pending).rejects.toThrow("aborted")

      await vi.advanceTimersByTimeAsync(5_000 * 3)
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })
})
