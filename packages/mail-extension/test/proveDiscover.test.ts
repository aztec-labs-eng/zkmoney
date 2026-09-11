/**
 * Finding a prover without being told: the service's health names one, the build's default is the
 * fallback, a prover that cannot be presented a token is passed over, and nothing answering means
 * the browser proves. The setting, when there is one, is never second-guessed.
 */

import { describe, expect, it } from "vitest"

import { discoverProver, proverNamedBy } from "../src/prove/discover"
import { STAGES } from "../src/prove/offscreen/protocol"
import type { ProofJob } from "../src/prove/queue/store"
import { proofLine } from "../src/prove/queue/watch"

type Answer = { status?: number; body?: unknown; hang?: boolean; throws?: boolean }

/** A fetch that answers by origin and records what was asked. */
function fakeFetch(answers: Record<string, Answer>) {
  const asked: string[] = []
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    asked.push(url)
    const answer = answers[new URL(url).origin]
    if (!answer || answer.throws) throw new TypeError("Failed to fetch")
    if (answer.hang) {
      await new Promise((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
      )
    }
    return new Response(JSON.stringify(answer.body ?? {}), {
      status: answer.status ?? 200,
      headers: { "content-type": "application/json" },
    })
  }) as typeof fetch
  return { fetchImpl, asked }
}

const SCANNER = "http://scanner.test"
const NAMED = "http://named.test:8091"
const DEFAULT = "http://default.test:8091"

const scanner = (prover: string) => ({
  body: { status: "ok", lanes: { proving: `queued to ${prover}, no bearer token` } },
})
const prover = (over: Record<string, unknown> = {}) => ({
  body: { status: "ok", testMode: true, invoiceTree: "configured", ...over },
})

const options = (fetchImpl: typeof fetch, token?: string) => ({
  fetchImpl,
  scannerOrigin: SCANNER,
  defaultOrigin: DEFAULT,
  token,
  timeoutMs: 50,
})

describe("discovering a prover", () => {
  it("takes the prover the service names", async () => {
    const { fetchImpl, asked } = fakeFetch({ [SCANNER]: scanner(NAMED), [NAMED]: prover() })
    const chosen = await discoverProver(options(fetchImpl))
    expect(chosen).toEqual({ config: { where: "remote", baseUrl: NAMED }, via: "discovered" })
    expect(asked).toEqual([`${SCANNER}/health`, `${NAMED}/health`])
  })

  it("falls back to the build's default when the service is down", async () => {
    const { fetchImpl, asked } = fakeFetch({ [DEFAULT]: prover() })
    const chosen = await discoverProver(options(fetchImpl))
    expect(chosen.config).toEqual({ where: "remote", baseUrl: DEFAULT })
    expect(chosen.via).toBe("discovered")
    expect(asked).toEqual([`${SCANNER}/health`, `${DEFAULT}/health`])
  })

  it("tries the default after a named prover that does not answer", async () => {
    const { fetchImpl } = fakeFetch({
      [SCANNER]: scanner(NAMED),
      [NAMED]: { throws: true },
      [DEFAULT]: prover(),
    })
    expect((await discoverProver(options(fetchImpl))).config.baseUrl).toBe(DEFAULT)
  })

  it("asks the named prover once when it is also the default", async () => {
    const { fetchImpl, asked } = fakeFetch({ [SCANNER]: scanner(DEFAULT), [DEFAULT]: prover() })
    await discoverProver(options(fetchImpl))
    expect(asked.filter((url) => url.startsWith(DEFAULT))).toHaveLength(1)
  })

  it("proves in the browser when nothing answers", async () => {
    const { fetchImpl } = fakeFetch({})
    expect(await discoverProver(options(fetchImpl))).toEqual({
      config: { where: "local" },
      via: "fallback",
    })
  })

  it("does not wait on a prover that hangs", async () => {
    const { fetchImpl } = fakeFetch({ [SCANNER]: { hang: true }, [DEFAULT]: { hang: true } })
    const started = Date.now()
    expect((await discoverProver(options(fetchImpl))).via).toBe("fallback")
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it("passes over a prover without the tree on disk", async () => {
    const { fetchImpl } = fakeFetch({ [DEFAULT]: prover({ invoiceTree: "unavailable" }) })
    expect((await discoverProver(options(fetchImpl))).via).toBe("fallback")
  })

  it("passes over a prover outside test mode when it holds no token", async () => {
    const { fetchImpl } = fakeFetch({ [DEFAULT]: prover({ testMode: false }) })
    expect((await discoverProver(options(fetchImpl))).via).toBe("fallback")
  })

  it("presents the token to a prover outside test mode", async () => {
    const { fetchImpl } = fakeFetch({ [DEFAULT]: prover({ testMode: false }) })
    expect((await discoverProver(options(fetchImpl, "secret"))).config).toEqual({
      where: "remote",
      baseUrl: DEFAULT,
      authToken: "secret",
    })
  })

  it("reads the origin out of the service's proving line", () => {
    expect(proverNamedBy({ lanes: { proving: "queued to http://x.test:8091/, bearer set" } })).toBe(
      "http://x.test:8091",
    )
    expect(proverNamedBy({ lanes: { proving: "in this process" } })).toBeNull()
    expect(proverNamedBy({ lanes: {} })).toBeNull()
    expect(proverNamedBy(null)).toBeNull()
  })
})

const job = (over: Partial<ProofJob>): ProofJob => ({
  id: "m",
  status: "done",
  bytes: 1,
  bodyHash: null,
  done: 3,
  total: 3,
  note: "proved",
  attempts: 1,
  enqueuedAt: 0,
  startedAt: 0,
  finishedAt: 90_000,
  beatAt: 0,
  error: null,
  resultBytes: 10,
  ...over,
})

describe("what the status line says about where a proof went", () => {
  it("names a prover the keeper found", () => {
    expect(proofLine(job({ where: "remote", via: "discovered" }))).toBe(
      "Proved in 1m 30s, by the proving service the extension found",
    )
  })

  it("names a prover the reader chose", () => {
    expect(proofLine(job({ where: "remote", via: "configured" }))).toBe(
      "Proved in 1m 30s, by the proving service",
    )
  })

  it("says when the browser proved because no service answered", () => {
    expect(proofLine(job({ where: "local", via: "fallback" }))).toBe(
      "Proved in 1m 30s, in this browser, as no proving service answered",
    )
  })

  it("says why a service the keeper found did not take the job", () => {
    const rerouted = job({
      where: "local",
      via: "fallback",
      fallbackReason: "the prover at prover.test:8092 answered 429 prover_busy: the prover is busy",
    })
    expect(proofLine(rerouted)).toBe(
      "Proved in 1m 30s, in this browser, as the prover at prover.test:8092 answered 429 prover_busy: the prover is busy",
    )
  })

  it("counts the attachment's proofs and says where a run is", () => {
    const running = job({
      status: "running",
      note: STAGES.pages,
      done: 6,
      total: 14,
      where: "remote",
      via: "discovered",
    })
    expect(proofLine(running, 75_000)).toBe(
      "Proving the attachment's pages 7 of 14, 1m 15s, on the proving service",
    )
  })
})
