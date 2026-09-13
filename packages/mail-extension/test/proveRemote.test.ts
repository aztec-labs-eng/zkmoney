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
import { canonicalPdfMessage } from "./tree/boundFixtures"
import { planBoundLeaves } from "../src/prove/tree/boundOrchestrate"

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
    expect((failure as ProveFailure).reason).toBe(
      "the prover at prover.test stopped: the seam would not join",
    )
  })

  it("treats a busy service as a job to run again, and says so in its words", async () => {
    const service = fakeService([], 429)
    const failure = await proveInvoiceRemotely(
      { baseUrl: "http://prover.test", fetchImpl: service.fetchImpl, pollMs: 1 },
      request,
    ).catch((e: unknown) => e)
    expect((failure as ProveFailure).retryable).toBe(true)
    expect((failure as ProveFailure).status).toBe(429)
    expect((failure as ProveFailure).message).toBe(
      "the prover at prover.test answered 429 prover_busy: the prover is busy",
    )
  })

  it.each([
    [401, { error: "unauthorized", reason: "bad_token" }, false],
    [
      503,
      { error: "the invoice circuits are not on this host", reason: "circuit_unavailable" },
      true,
    ],
    [409, { error: "the request does not match the message", reason: "anchor_mismatch" }, false],
  ])("names a %s refusal with the prover's status and reason", async (status, body, again) => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
    const failure = (await proveInvoiceRemotely(
      { baseUrl: "http://prover.test:8092", fetchImpl, pollMs: 1 },
      request,
    ).catch((e: unknown) => e)) as ProveFailure
    expect(failure.message).toBe(
      `the prover at prover.test:8092 answered ${status} ${body.reason}: ${body.error}`,
    )
    expect(failure.retryable).toBe(again)
  })

  it("names a prover that did not answer by its host", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("Failed to fetch")
    }) as unknown as typeof fetch
    const failure = (await proveInvoiceRemotely(
      { baseUrl: "http://prover.test:8092", fetchImpl, pollMs: 1 },
      request,
    ).catch((e: unknown) => e)) as ProveFailure
    expect(failure.message).toBe("the prover at prover.test:8092 did not answer")
    expect(failure.retryable).toBe(true)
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
  // The keeper probes for a prover on wake-up; a unit test has no network to find one on.
  globalThis.fetch = async () => {
    throw new TypeError("Failed to fetch")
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

const refusing = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

const unreachable = (async () => {
  throw new TypeError("Failed to fetch")
}) as unknown as typeof fetch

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
      expect(failed?.error).toBe("the prover at prover.test stopped: signing domain is not aligned")
    } finally {
      vi.useRealTimers()
    }
  })

  it("lets the PDF pipeline own planning beyond the legacy body leaf budget", async () => {
    const message = canonicalPdfMessage(new Uint8Array(160_000).fill(65))
    const bodyBase64 = Buffer.from(message.body).toString("base64")
    await enqueueJob(job("large-pdf"), bodyBase64, message.headers)
    await run(
      {
        id: "large-pdf",
        bodyBase64,
        headers: message.headers,
        bytes: message.body.length,
        bodyHash: null,
        prover: { where: "local" },
      },
      {
        proveLocally: async (body, headers, onProgress) => {
          expect(headers).toBe(message.headers)
          const total = 2 * planBoundLeaves(body).chunks.length - 1
          expect(total).toBeGreaterThan(18)
          onProgress({ done: 1, total, stage: "proving" })
          return proof()
        },
      },
    )
    expect((await readJob("large-pdf"))?.status).toBe("done")
    expect(fake.sent.find((message) => message.kind === "started")).toMatchObject({ total: 0 })
  })

  it("hands a job to the browser when a prover the keeper found does not answer", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    try {
      const expected = proof()
      await enqueueJob(job("m1"), "AQID", "From: a@b.example")
      let local = 0
      await run(
        {
          id: "m1",
          bodyBase64: "AQID",
          headers: "From: a@b.example",
          bytes: 3,
          bodyHash: "bh",
          prover: { where: "remote", baseUrl: "http://prover.test:8092" },
          via: "discovered",
        },
        {
          fetchImpl: unreachable,
          pollMs: 1,
          proveLocally: async () => {
            local++
            return expected
          },
        },
      )
      expect(local).toBe(1)
      const done = await readJob("m1")
      expect(done?.status).toBe("done")
      expect(done?.where).toBe("local")
      expect(done?.via).toBe("fallback")
      expect(done?.fallbackReason).toBe("the prover at prover.test:8092 did not answer")
      expect(fake.held.get("prove.result.m1")).toEqual({ id: "m1", ...expected })
    } finally {
      vi.useRealTimers()
    }
  })

  it("hands a job to the browser when a prover the keeper found refuses it", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    try {
      await enqueueJob(job("m1"), "AQID", "From: a@b.example")
      await run(
        {
          id: "m1",
          bodyBase64: "AQID",
          headers: "",
          bytes: 3,
          bodyHash: null,
          prover: { where: "remote", baseUrl: "http://prover.test:8092" },
          via: "discovered",
        },
        {
          fetchImpl: refusing(503, {
            error: "the invoice circuits are not on this host",
            reason: "circuit_unavailable",
          }),
          pollMs: 1,
          proveLocally: async () => proof(),
        },
      )
      const done = await readJob("m1")
      expect(done?.status).toBe("done")
      expect(done?.fallbackReason).toBe(
        "the prover at prover.test:8092 answered 503 circuit_unavailable: the invoice circuits are not on this host",
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it("holds a job to a prover the reader chose, and fails it in the prover's words", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    try {
      await enqueueJob(job("m1"), "AQID", "From: a@b.example")
      let local = 0
      await run(
        {
          id: "m1",
          bodyBase64: "AQID",
          headers: "",
          bytes: 3,
          bodyHash: null,
          prover: { where: "remote", baseUrl: "http://prover.test:8092" },
          via: "configured",
        },
        {
          fetchImpl: refusing(401, { error: "unauthorized", reason: "bad_token" }),
          pollMs: 1,
          proveLocally: async () => {
            local++
            return proof()
          },
        },
      )
      expect(local).toBe(0)
      const failed = await readJob("m1")
      expect(failed?.status).toBe("failed")
      expect(failed?.error).toBe(
        "the prover at prover.test:8092 answered 401 bad_token: unauthorized",
      )
    } finally {
      vi.useRealTimers()
    }
  })
})
