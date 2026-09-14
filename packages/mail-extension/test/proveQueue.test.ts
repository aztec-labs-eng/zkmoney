/**
 * What the extension will and will not start proving by itself, and the words it says while it does.
 *
 * A proof is minutes of every core and a mailbox holds hundreds of messages, so the two rules worth
 * holding under test are the gate — an aligned signature and a total the classifier stands behind —
 * and the cap, which has to survive a scan checking it from four fetches at once.
 */

import { readFileSync } from "node:fs"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { parseKeyRecord, verifyMessage, type DkimVerification } from "@obsidion/mail-core"

import { cancelProof, enqueueProof, queueReadInvoice } from "../src/background/proveQueue"
import { signedBodyFor, signedBodyOf } from "../src/background/prove"
import { STAGES } from "../src/prove/offscreen/protocol"
import { enqueueJob, readJobs, type ProofJob } from "../src/prove/queue/store"
import { proofLine } from "../src/prove/queue/watch"
import { printedMessage } from "./e2e/message.ts"

vi.mock("../src/background/prove", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/background/prove")>(),
  signedBodyFor: vi.fn(),
}))

const RECORDS = (
  JSON.parse(readFileSync(new URL("fixtures/corpus/keys.json", import.meta.url), "utf8")) as {
    records: Record<string, string>
  }
).records

const CORPUS = (selector: string, domain: string) => {
  const text = RECORDS[`${selector}._domainkey.${domain}`]
  if (text === undefined) return Promise.resolve({ status: "no-record" as const, reason: selector })
  const parsed = parseKeyRecord(text)
  return Promise.resolve(
    "record" in parsed
      ? { status: "found" as const, records: [parsed.record], dnssecValidated: false }
      : { status: "malformed" as const, reason: parsed.reason },
  )
}

/** Enough of the extensions API for the queue, which is storage plus the two calls that wake a
 *  proving document. */
function installFakeChrome(): void {
  vi.clearAllMocks()
  const held = new Map<string, unknown>()
  const read = (keys: string | string[] | null) => {
    const names = keys === null ? [...held.keys()] : Array.isArray(keys) ? keys : [keys]
    return Object.fromEntries(
      names.filter((name) => held.has(name)).map((name) => [name, held.get(name)]),
    )
  }
  // The keeper probes for a prover on wake-up; a unit test has no network to find one on.
  globalThis.fetch = async () => {
    throw new TypeError("Failed to fetch")
  }
  globalThis.chrome = {
    storage: {
      local: {
        get: async (keys: string | string[] | null) => read(keys),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [name, value] of Object.entries(items)) held.set(name, value)
        }),
        remove: async (keys: string | string[]) => {
          for (const name of Array.isArray(keys) ? keys : [keys]) held.delete(name)
        },
        getKeys: async () => [...held.keys()],
      },
      onChanged: { addListener: () => undefined, removeListener: () => undefined },
    },
    alarms: { create: vi.fn(async () => undefined), clear: vi.fn(async () => undefined) },
    offscreen: { hasDocument: vi.fn(async () => true), createDocument: vi.fn(async () => undefined) },
    runtime: { sendMessage: vi.fn(async () => undefined) },
  } as unknown as typeof chrome
}

const verified = async (): Promise<DkimVerification> => {
  const message = printedMessage()
  return verifyMessage(message.raw, { lookupKey: message.lookupKey!, allowExpired: true })
}

const unaligned = async (): Promise<DkimVerification> => {
  const raw = new Uint8Array(
    readFileSync(new URL("fixtures/corpus/esp-unaligned.eml", import.meta.url)),
  )
  return verifyMessage(raw, { lookupKey: CORPUS, allowExpired: true })
}

describe("proofs the extension starts by itself", () => {
  beforeEach(installFakeChrome)

  it("queues an aligned invoice that carries a total", async () => {
    const job = await queueReadInvoice("one", await verified(), true, "")
    expect(job?.status).toBe("queued")
    expect(job?.bodyHash).not.toBeNull()
    expect((await readJobs()).map((held) => held.id)).toEqual(["one"])
  })

  it("leaves a message with no total alone", async () => {
    expect(await queueReadInvoice("one", await verified(), false, "")).toBeNull()
    expect(await readJobs()).toHaveLength(0)
  })

  it("leaves a signature that is not the supplier's own alone", async () => {
    const verification = await unaligned()
    expect(verification.outcome).toBe("verified-but-unaligned")
    expect(await queueReadInvoice("one", verification, true, "")).toBeNull()
    expect(await readJobs()).toHaveLength(0)
  })

  it("reads the same message twice without queueing it twice", async () => {
    const verification = await verified()
    await queueReadInvoice("one", verification, true, "")
    expect(await queueReadInvoice("one", verification, true, "")).toBeNull()
    expect(await readJobs()).toHaveLength(1)
  })

  // The scan fetches four messages at once, so the cap is only real if it holds against four reads
  // that all check it before any of them has taken a place.
  it("holds three outstanding jobs against a whole batch arriving at once", async () => {
    const verification = await verified()
    const queued = await Promise.all(
      ["a", "b", "c", "d", "e"].map((id) => queueReadInvoice(id, verification, true, "")),
    )
    expect(queued.filter(Boolean)).toHaveLength(3)
    expect(await readJobs()).toHaveLength(3)
  })

  it("takes another once one of them is out of the way", async () => {
    const verification = await verified()
    for (const id of ["a", "b", "c", "d"]) await queueReadInvoice(id, verification, true, "")
    expect(await readJobs()).toHaveLength(3)

    const [first] = await readJobs()
    await chrome.storage.local.set({ [`prove.job.${first.id}`]: { ...first, status: "done" } })
    expect(await queueReadInvoice("d", verification, true, "")).not.toBeNull()
    expect(await readJobs()).toHaveLength(4)
  })
})

describe("PDF envelope admission, even when a caller bypasses preflight", () => {
  beforeEach(installFakeChrome)

  const headers = 'MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"'
  const part =
    '--b\r\nContent-Type: application/pdf; name="invoice.pdf"\r\n' +
    'Content-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="invoice.pdf"\r\n\r\n' +
    Buffer.from("%PDF-1.4\nsynthetic admission fixture\n%%EOF\n").toString("base64") + "\r\n"
  const body = (cover = "") =>
    "--b\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\n" +
    `${cover}\r\n${part}--b--\r\n`
  // Queue admission takes verification/classification as given; these synthetic returned bodies
  // exercise only the envelope gate, without parsing a PDF or performing another signature check.
  const verificationOf = async (signedBody: string): Promise<DkimVerification> => ({
    ...await verified(),
    signedBody,
  })
  const unsupported = [
    {
      name: "a missing closing boundary",
      body: () => body().replace("--b--\r\n", ""),
      reason: /MIME|boundary/i,
    },
    {
      name: "conflicting attachment headers",
      body: () => body().replace("Content-Transfer-Encoding: base64", "Content-Transfer-Encoding: base64\r\nContent-Transfer-Encoding: 7bit"),
      reason: /MIME|header|encoding/i,
    },
    {
      name: "multiple PDFs",
      body: () => body().replace("--b--\r\n", `${part}--b--\r\n`),
      reason: /multiple PDF parts/,
    },
    {
      name: "an unsupported PDF encoding",
      body: () => body().replace("Content-Transfer-Encoding: base64", "Content-Transfer-Encoding: 7bit"),
      reason: /not base64 encoded/,
    },
  ]

  function expectNoWritesOrWake(): void {
    expect(chrome.storage.local.set).not.toHaveBeenCalled()
    expect(chrome.alarms.create).not.toHaveBeenCalled()
    expect(chrome.offscreen.hasDocument).not.toHaveBeenCalled()
    expect(chrome.offscreen.createDocument).not.toHaveBeenCalled()
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled()
  }

  it.each(unsupported)("does not automatically persist or wake for $name", async (fixture) => {
    expect(await queueReadInvoice("one", await verificationOf(fixture.body()), true, headers)).toBeNull()
    expectNoWritesOrWake()
    expect(await readJobs()).toEqual([])
  })

  it.each(unsupported)("refuses manual admission for $name before storage or wake", async (fixture) => {
    const signed = signedBodyOf("one", await verificationOf(fixture.body()), headers)
    vi.mocked(signedBodyFor).mockResolvedValueOnce(signed)
    await expect(enqueueProof("one")).rejects.toThrow(fixture.reason)
    expectNoWritesOrWake()
    expect(await readJobs()).toEqual([])
  })

  it.each([
    body(),
    body("Your invoice is attached."),
    body("<p>Invoice attached</p>").replace("text/plain", "text/html"),
    body().replace("--b--\r\n", "--b\r\nContent-Type: text/plain\r\n\r\nTerms\r\n--b--\r\n"),
  ])("admits a supported envelope through automatic and manual paths", async (supported) => {
    const verification = await verificationOf(supported)
    expect((await queueReadInvoice("automatic", verification, true, headers))?.status).toBe("queued")
    vi.mocked(signedBodyFor).mockResolvedValueOnce(signedBodyOf("manual", verification, headers))
    expect((await enqueueProof("manual")).status).toBe("queued")
    expect((await readJobs()).map((job) => job.id).sort()).toEqual(["automatic", "manual"])
  })

  it.each(["queued", "running"] as const)("does not wake a stored unsupported %s job on manual reattachment", async (status) => {
    const accepted = signedBodyOf("one", await verificationOf(body()), headers)
    vi.mocked(signedBodyFor).mockResolvedValueOnce(accepted)
    const existing = await enqueueProof("one")
    const refused = signedBodyOf("one", await verificationOf(body().replace("--b--\r\n", `${part}--b--\r\n`)), headers)
    await enqueueJob({ ...existing, status }, refused.base64, refused.headers)
    vi.clearAllMocks()

    await expect(enqueueProof("one")).rejects.toThrow(/multiple PDF parts/)
    expect(signedBodyFor).not.toHaveBeenCalled()
    expectNoWritesOrWake()
    expect((await readJobs())[0]?.status).toBe(status)
  })

  it("checks a replacement before stopping an existing run", async () => {
    const accepted = signedBodyOf("one", await verificationOf(body()), headers)
    vi.mocked(signedBodyFor).mockResolvedValueOnce(accepted)
    const existing = await enqueueProof("one")
    await enqueueJob({ ...existing, status: "running" }, accepted.base64, accepted.headers)
    vi.clearAllMocks()
    vi.mocked(signedBodyFor).mockResolvedValueOnce(
      signedBodyOf("one", await verificationOf(body().replace("--b--\r\n", `${part}--b--\r\n`)), headers),
    )

    await expect(enqueueProof("one", true)).rejects.toThrow(/multiple PDF parts/)
    expectNoWritesOrWake()
    expect((await readJobs())[0]?.status).toBe("running")
  })
})

describe("what a proof's progress says", () => {
  const job = (patch: Partial<ProofJob>): ProofJob => ({
    id: "one",
    status: "running",
    bytes: 4096,
    bodyHash: null,
    done: 0,
    total: 0,
    note: STAGES.proving,
    attempts: 1,
    enqueuedAt: 0,
    startedAt: 60_000,
    finishedAt: null,
    beatAt: 0,
    error: null,
    resultBytes: 0,
    ...patch,
  })

  it("names the chunk being worked on, not the ones behind it", () => {
    expect(proofLine(job({ done: 2, total: 9 }), 102_000)).toBe("Proving 3 of 9, 42s")
  })

  // The plan is known before the backend is, so a count here would claim work that has not begun.
  it("says the prover is starting, with no count, while it loads", () => {
    expect(proofLine(job({ note: STAGES.starting, total: 9 }), 63_000)).toBe(
      "Starting the prover, 3s",
    )
  })

  it("says the last leaf is landing rather than counting past the total", () => {
    expect(proofLine(job({ note: STAGES.closing, done: 9, total: 9 }), 180_000)).toBe(
      "Closing the proof, 2m",
    )
  })

  it("reports a finished proof as finished", () => {
    const done = job({ status: "done", finishedAt: 300_000, resultBytes: 86_000 })
    expect(proofLine(done)).toBe("Proved in 4m, entirely in this browser")
  })

  it("reports a failure with its reason", () => {
    expect(proofLine(job({ status: "failed", error: "the seam would not join" }))).toBe(
      "Proving stopped: the seam would not join",
    )
  })

  it("says a proof was dropped rather than showing a time for one that is gone", () => {
    const dropped = job({ status: "done", finishedAt: 300_000, resultBytes: 0 })
    expect(proofLine(dropped)).toBe("Proved, and the proof was dropped to save space")
  })
})

describe("cancelling a proof from the popup", () => {
  beforeEach(installFakeChrome)

  const running = (overrides: Partial<ProofJob>): ProofJob => ({
    id: "one",
    status: "running",
    bytes: 3,
    bodyHash: "bh",
    done: 0,
    total: 0,
    note: "starting",
    attempts: 1,
    enqueuedAt: 0,
    startedAt: 1,
    finishedAt: null,
    beatAt: 1,
    error: null,
    resultBytes: 0,
    ...overrides,
  })
  const closeDocument = () => {
    chrome.runtime.sendMessage = vi.fn(async () => ({ held: true })) as typeof chrome.runtime.sendMessage
    chrome.offscreen.closeDocument = vi.fn(async () => undefined)
  }

  it("closes the document holding a local run and fails the job as cancelled", async () => {
    await enqueueJob(running({}), "AAAA", "h")
    closeDocument()
    const cancelled = await cancelProof("one")
    expect([cancelled?.status, cancelled?.error]).toEqual(["failed", "cancelled"])
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "stop", id: "one" }),
    )
    expect(chrome.offscreen.closeDocument).toHaveBeenCalledTimes(1)
  })

  it("tells the service to drop the run it holds", async () => {
    await enqueueJob(
      running({ where: "remote", remote: { id: "r1", baseUrl: "http://prover.test" } }),
      "AAAA",
      "h",
    )
    closeDocument()
    const calls: [string, string | undefined][] = []
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push([String(url), init?.method])
      return new Response("{}", { status: 200 })
    }) as typeof fetch
    expect((await cancelProof("one"))?.error).toBe("cancelled")
    expect(calls).toEqual([["http://prover.test/prove/invoice/r1", "DELETE"]])
  })

  it("fails a waiting job where it waits, with no document to close", async () => {
    await enqueueJob(running({ status: "queued", startedAt: null }), "AAAA", "h")
    closeDocument()
    expect((await cancelProof("one"))?.error).toBe("cancelled")
    expect(chrome.offscreen.closeDocument).not.toHaveBeenCalled()
  })

  it("leaves a settled job as it is", async () => {
    await enqueueJob(running({ status: "done", finishedAt: 2 }), "AAAA", "h")
    closeDocument()
    expect((await cancelProof("one"))?.status).toBe("done")
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled()
  })
})
