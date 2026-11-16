import { request as httpRequest } from "node:http"
import { setTimeout as sleep } from "node:timers/promises"
import { MEDIA_TYPE_REQUEST, encapsulateRequest, encodeRequest } from "@obsidion/ohttp"
import { describe, expect, it } from "vitest"
import {
  REQUEST_COPIES,
  maxEncapsulatedRequest,
  parseLimits,
  requestBudget,
  responseCost,
} from "../src/budget.js"
import { parseTargets } from "../src/config.js"
import {
  LIMITS,
  keyList,
  request,
  send,
  startGateway,
  startUpstream,
  target,
  type Gateway,
  type Sent,
} from "./support.js"

const NODE = "https://node.example"
const HEADERS = { "content-type": MEDIA_TYPE_REQUEST }

/** Posts `headers` alone, then `body` if given, and resolves with the status. */
function rawPost(
  gateway: Gateway,
  headers: Record<string, string>,
  body?: Uint8Array,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${gateway.url}/gateway`, { method: "POST", headers }, (res) => {
      res.resume()
      resolve(res.statusCode!)
      req.destroy()
    })
    req.on("error", reject)
    req.flushHeaders()
    if (body) req.end(body)
  })
}

function heldUpstream() {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  return {
    release: () => release(),
    // Holds only requests with a body over 1 KiB.
    upstream: startUpstream(async (req, res) => {
      if (req.body.length > 1024) await held
      res.end("{}")
    }),
  }
}

describe("memory budget", () => {
  it("refuses at boot a TARGETS whose responses alone could exceed the budget", () => {
    const targets = parseTargets(
      JSON.stringify([target("node", "http://127.0.0.1:1", { concurrency: 64 })]),
      {},
    )
    const reserved = 64 * responseCost(targets[0]!)
    const enough = reserved + REQUEST_COPIES * maxEncapsulatedRequest(targets)
    expect(requestBudget(targets, { ...LIMITS, memoryBudgetBytes: enough })).toBe(enough - reserved)
    expect(() => requestBudget(targets, { ...LIMITS, memoryBudgetBytes: enough - 1 })).toThrow(
      /MEMORY_BUDGET_BYTES/,
    )
  })

  it.each([
    ["no length", { "transfer-encoding": "chunked" }, 411],
    ["a length over every target's cap", { "content-length": String(100 * 1024 * 1024) }, 413],
  ])("answers a body with %s before reading it", async (_name, headers, status) => {
    const gateway = await startGateway([target("node", "http://127.0.0.1:9")])
    expect(await rawPost(gateway, { "content-type": MEDIA_TYPE_REQUEST, ...headers })).toBe(status)
  })

  it("answers 503 unread while the in-flight request count is full", async () => {
    const { release, upstream } = heldUpstream()
    const up = await upstream
    const gateway = await startGateway([target("node", up.origin)], {
      limits: { maxInFlight: 1 },
    })
    const big = request(NODE, { content: new Uint8Array(2048) })
    const first = send(gateway, big)
    while (up.seen.length === 0) await sleep(5)
    expect(await rawPost(gateway, { ...HEADERS, "content-length": "4096" })).toBe(503)
    release()
    expect((await first).response?.status).toBe(200)
    expect((await send(gateway, request(NODE))).response?.status).toBe(200)
  })

  it("answers 503 unread while in-flight request bytes fill the budget", async () => {
    const { release, upstream } = heldUpstream()
    const up = await upstream
    const node = target("node", up.origin, { maxRequestBytes: 245_760 })
    const targets = parseTargets(JSON.stringify([node]), {})
    const memoryBudgetBytes =
      node.concurrency * responseCost(targets[0]!) +
      REQUEST_COPIES * (maxEncapsulatedRequest(targets) + 2048)
    const gateway = await startGateway([node], { limits: { memoryBudgetBytes } })
    const big = request(NODE, { content: new Uint8Array(200_000) })
    const first = send(gateway, big)
    while (up.seen.length === 0) await sleep(5)
    const largest = String(maxEncapsulatedRequest(targets))
    expect(await rawPost(gateway, { ...HEADERS, "content-length": largest })).toBe(503)
    expect((await send(gateway, request(NODE))).response?.status).toBe(200)
    release()
    expect((await first).response?.status).toBe(200)
  })
})

describe("response memory", () => {
  it("holds a target's slot until its sealed answer is written", async () => {
    const body = Buffer.alloc(6 * 1024 * 1024)
    const up = await startUpstream((_req, res) => res.end(body))
    const node = target("node", up.origin, { concurrency: 1, maxResponseBytes: 8 * 1024 * 1024 })
    const gateway = await startGateway([node], {
      limits: { memoryBudgetBytes: 256 * 1024 * 1024 },
    })
    const config = (await keyList(gateway))[0]!
    const sealed = await encapsulateRequest(config, encodeRequest(request(NODE)))
    // A client that never reads its answer, so the gateway cannot finish writing it.
    const stalled = httpRequest(`${gateway.url}/gateway`, { method: "POST", headers: HEADERS })
    const answered = new Promise((resolve) => stalled.on("response", resolve))
    stalled.end(sealed.encapsulated)
    await answered

    expect((await send(gateway, request(NODE))).response?.status).toBe(503)
    stalled.destroy()
    let status: number | undefined
    for (let i = 0; i < 100 && status !== 200; i++) {
      await sleep(10)
      status = (await send(gateway, request(NODE))).response?.status
    }
    expect(status).toBe(200)
  })
})

/** The status the client sees: the sealed one once the request opened, else the outer one. */
const statusOf = (sent: Sent) => sent.response?.status ?? sent.status

/** Polls `read` until it gives `want`, for up to a second, and returns the last value. */
async function eventually<T>(read: () => T | Promise<T>, want: T): Promise<T> {
  let got = await read()
  for (let i = 0; i < 100 && got !== want; i++) {
    await sleep(10)
    got = await read()
  }
  return got
}

/** Posts a sealed request in full, then closes the connection without reading the answer. */
async function postAndLeave(gateway: Gateway) {
  const config = (await keyList(gateway))[0]!
  const sealed = await encapsulateRequest(config, encodeRequest(request(NODE)))
  const req = httpRequest(`${gateway.url}/gateway`, { method: "POST", headers: HEADERS })
  req.on("error", () => {})
  await new Promise<void>((resolve) => req.end(sealed.encapsulated, resolve))
  return () => req.destroy()
}

describe("a client that leaves", () => {
  it("leaves the target free once the call ends, though it closed right after its body", async () => {
    const up = await startUpstream((_req, res) => res.end("{}"))
    const gateway = await startGateway([target("node", up.origin, { concurrency: 1 })])
    for (let i = 0; i < 3; i++) (await postAndLeave(gateway))()

    expect(await eventually(async () => statusOf(await send(gateway, request(NODE))), 200)).toBe(
      200,
    )
  })

  it.each([
    ["the target's slot", { concurrency: 1 }, {}],
    ["the request's memory", {}, { maxInFlight: 1 }],
  ])("aborts its call, and holds %s until the call ends", async (_, extra, limits) => {
    let signal: AbortSignal | undefined
    let finish = () => {}
    // Holds the first call, ignoring its abort, until the test ends it.
    const fetchImpl: typeof fetch = async (_input, init) => {
      if (signal) return new Response("{}")
      signal = init?.signal ?? undefined
      return new Promise((resolve) => (finish = () => resolve(new Response("{}"))))
    }
    const gateway = await startGateway([target("node", "http://127.0.0.1:9", extra)], {
      limits,
      fetchImpl,
    })
    const leave = await postAndLeave(gateway)
    await eventually(() => signal !== undefined, true)
    leave()

    expect(await eventually(() => signal?.aborted, true)).toBe(true)
    expect(statusOf(await send(gateway, request(NODE)))).toBe(503)
    finish()
    expect(await eventually(async () => statusOf(await send(gateway, request(NODE))), 200)).toBe(
      200,
    )
  })
})

describe("limits", () => {
  it("reads the budget from the environment and refuses a value that is not a count", () => {
    expect(parseLimits({ MEMORY_BUDGET_BYTES: "1048576", MAX_IN_FLIGHT: "8" })).toEqual({
      memoryBudgetBytes: 1048576,
      maxInFlight: 8,
      maxConnections: 1024,
    })
    expect(() => parseLimits({ MAX_CONNECTIONS: "1e3" })).toThrow(/MAX_CONNECTIONS/)
  })
})
