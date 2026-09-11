/**
 * The queue's remote path: the keeper hands the proving document the setting, the document hands
 * the service the bytes and polls, and what it stores is the tree the service returned, under the
 * message's own id, exactly as the local path would store its own.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"

import { serveProvingQueue } from "../src/background/proveQueue"
import { CONFIG_KEY } from "../src/prove/index"
import { PROVE_CHANNEL, type QueuedWork, type QueueReport } from "../src/prove/offscreen/protocol"
import type { InvoiceProof } from "../src/prove/pipeline"
import { run } from "../src/prove/queue/runner"
import { enqueueJob, readJob } from "../src/prove/queue/store"
import { ProveFailure } from "../src/prove/prover"
import { proveInvoiceRemotely, type RemoteInvoiceJob } from "../src/prove/remote"

const proof = (): InvoiceProof => ({
  bodyDigest: "ab".repeat(32),
  bytes: 3,
  leaves: [{ claim: {} as InvoiceProof["leaves"][number]["claim"], proofFields: ["0x01"] }],
  keys: {} as InvoiceProof["keys"],
  timings: [],
  totalMs: 5,
  provedAt: 1,
  attachment: null,
})

/** A service that answers a POST with a queued job and each GET with the next state in `states`. */
function fakeService(states: Partial<RemoteInvoiceJob>[], postStatus = 202) {
  const calls: { url: string; init: RequestInit }[] = []
  let at = 0
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  const fetchImpl = (async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init })
    if (init.method === "POST") {
      return postStatus >= 400
        ? json(postStatus, { error: "the prover is busy", reason: "prover_busy" })
        : json(postStatus, {
            id: "job-1",
            status: "queued",
            done: 0,
            total: 0,
            stage: null,
            error: null,
            proof: null,
          })
    }
    const state = states[Math.min(at++, states.length - 1)]!
    return json(200, {
      id: "job-1",
      status: "running",
      done: 0,
      total: 0,
      stage: null,
      error: null,
      proof: null,
      ...state,
    })
  }) as typeof fetch
  return { calls, fetchImpl }
}

const request = { body: "AQID", headers: "From: a@b.example", bodyHash: "bh" }

describe("proving through the service", () => {
  it("posts the queue's bytes, reports each poll's progress, and returns the tree", async () => {
    const expected = proof()
    const service = fakeService([
      { status: "running", done: 1, total: 3, stage: "proving" },
      { status: "running", done: 3, total: 3, stage: "proving the attachment's pages" },
      { status: "done", done: 3, total: 3, proof: expected },
    ])
    const progress: unknown[] = []
    const got = await proveInvoiceRemotely(
      { baseUrl: "http://prover.test", authToken: "t", fetchImpl: service.fetchImpl, pollMs: 1 },
      request,
      (p) => progress.push(p),
    )
    expect(got).toEqual(expected)
    const [post, ...polls] = service.calls
    expect(post!.url).toBe("http://prover.test/prove/invoice")
    expect(JSON.parse(post!.init.body as string)).toEqual(request)
    expect((post!.init.headers as Record<string, string>).authorization).toBe("Bearer t")
    expect(polls.map((c) => c.url)).toEqual(Array(3).fill("http://prover.test/prove/invoice/job-1"))
    expect(progress).toEqual([
      { done: 0, total: 0, stage: "starting the prover" },
      { done: 1, total: 3, stage: "proving" },
      { done: 3, total: 3, stage: "proving the attachment's pages" },
      { done: 3, total: 3, stage: "closing the proof" },
    ])
  })

  it("stops on a job the service failed, and does not retry it", async () => {
    const service = fakeService([{ status: "failed", error: "the seam would not join" }])
    const failure = await proveInvoiceRemotely(
      { baseUrl: "http://prover.test", fetchImpl: service.fetchImpl, pollMs: 1 },
      request,
    ).catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(ProveFailure)
    expect((failure as ProveFailure).retryable).toBe(false)
    expect((failure as ProveFailure).reason).toBe("the seam would not join")
  })

  it("treats a busy service as a job to run again", async () => {
    const service = fakeService([], 429)
    const failure = await proveInvoiceRemotely(
      { baseUrl: "http://prover.test", fetchImpl: service.fetchImpl, pollMs: 1 },
      request,
    ).catch((e: unknown) => e)
    expect((failure as ProveFailure).retryable).toBe(true)
    expect((failure as ProveFailure).status).toBe(429)
  })
})

/** Enough of the extensions API for the keeper: storage, and the listener the document reports to. */
function installFakeChrome() {
  const held = new Map<string, unknown>()
  const sent: QueueReport[] = []
  let listener:
    | ((message: unknown, sender: unknown, respond: (r: unknown) => void) => boolean)
    | null = null
  const read = (keys: string | string[] | null) => {
    const names = keys === null ? [...held.keys()] : Array.isArray(keys) ? keys : [keys]
    return Object.fromEntries(names.filter((n) => held.has(n)).map((n) => [n, held.get(n)]))
  }
  globalThis.chrome = {
    storage: {
      local: {
        get: async (keys: string | string[] | null) => read(keys),
        set: async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) held.set(k, v)
        },
        remove: async (keys: string | string[]) => {
          for (const k of Array.isArray(keys) ? keys : [keys]) held.delete(k)
        },
        getKeys: async () => [...held.keys()],
      },
      onChanged: { addListener: () => undefined, removeListener: () => undefined },
    },
    alarms: { create: async () => undefined, clear: async () => undefined },
    offscreen: { hasDocument: async () => true, createDocument: async () => undefined },
    runtime: {
      onMessage: {
        addListener: (fn: typeof listener) => {
          listener = fn
        },
      },
      // The document's reports go to the keeper's listener, as they would across the runtime.
      sendMessage: async (message: QueueReport) => {
        sent.push(message)
        return new Promise((resolve) => listener?.(message, {}, resolve))
      },
    },
  } as unknown as typeof chrome
  return { held, sent }
}

const job = (id: string) => ({
  id,
  status: "queued" as const,
  bytes: 3,
  bodyHash: "bh",
  done: 0,
  total: 0,
  note: "queued",
  attempts: 0,
  enqueuedAt: 0,
  startedAt: null,
  finishedAt: null,
  beatAt: 0,
  error: null,
  resultBytes: 0,
})

describe("the keeper and the document, with the service configured", () => {
  let fake: ReturnType<typeof installFakeChrome>
  beforeEach(() => {
    fake = installFakeChrome()
    serveProvingQueue()
  })

  it("hands the document the setting and the body hash with the work", async () => {
    await chrome.storage.local.set({
      [CONFIG_KEY]: { where: "remote", baseUrl: "http://prover.test" },
    })
    await enqueueJob(job("m1"), "AQID", "From: a@b.example")
    const work = (await chrome.runtime.sendMessage({
      channel: PROVE_CHANNEL,
      kind: "take",
    })) as QueuedWork
    expect(work.prover).toEqual({ where: "remote", baseUrl: "http://prover.test" })
    expect(work.bodyHash).toBe("bh")
    expect((await readJob("m1"))?.where).toBe("remote")
  })

  it("defaults to the browser when nothing is configured", async () => {
    await enqueueJob(job("m1"), "AQID", "From: a@b.example")
    const work = (await chrome.runtime.sendMessage({
      channel: PROVE_CHANNEL,
      kind: "take",
    })) as QueuedWork
    expect(work.prover).toEqual({ where: "local" })
    expect((await readJob("m1"))?.where).toBe("local")
  })

  it("stores what the service proved under the message's id, as the local path would", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    try {
      const expected = proof()
      const service = fakeService([{ status: "done", done: 1, total: 1, proof: expected }])
      await enqueueJob(job("m1"), "AQID", "From: a@b.example")
      await run(
        {
          id: "m1",
          bodyBase64: "AQID",
          headers: "From: a@b.example",
          bytes: 3,
          bodyHash: "bh",
          prover: { where: "remote", baseUrl: "http://prover.test" },
        },
        { fetchImpl: service.fetchImpl, pollMs: 1 },
      )
      const done = fake.sent.find((m) => m.kind === "done")
      expect(done && "proof" in done ? done.proof : null).toEqual({ id: "m1", ...expected })
      expect(JSON.parse(service.calls[0]!.init.body as string)).toEqual({
        body: "AQID",
        headers: "From: a@b.example",
        bodyHash: "bh",
      })
      expect(fake.held.get("prove.result.m1")).toEqual({ id: "m1", ...expected })
      expect((await readJob("m1"))?.status).toBe("done")
    } finally {
      vi.useRealTimers()
    }
  })

  it("reports a service that refused as a failed job", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    try {
      const service = fakeService([{ status: "failed", error: "signing domain is not aligned" }])
      await enqueueJob(job("m1"), "AQID", "From: a@b.example")
      await run(
        {
          id: "m1",
          bodyBase64: "AQID",
          headers: "",
          bytes: 3,
          bodyHash: null,
          prover: { where: "remote", baseUrl: "http://prover.test" },
        },
        { fetchImpl: service.fetchImpl, pollMs: 1 },
      )
      const failed = await readJob("m1")
      expect(failed?.status).toBe("failed")
      expect(failed?.error).toBe("signing domain is not aligned")
    } finally {
      vi.useRealTimers()
    }
  })
})
