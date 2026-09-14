import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { enqueueProof, serveProvingQueue } from "../src/background/proveQueue"
import { signedBodyFor } from "../src/background/prove"
import {
  needsProofRefresh, PDF_PROOF_REVISION, readJob, readResult, writeJob, writeResult,
  type ProofJob, type StoredProof,
} from "../src/prove/queue/store"
import { PROVE_CHANNEL, type QueueReport, type QueuedWork } from "../src/prove/offscreen/protocol"

vi.mock("../src/background/prove", () => ({
  signedBodyFor: vi.fn(async (id: string) => ({ id, bytes: 3, base64: "YWJj", bodyHash: "hash", headers: "" })),
  signedBodyOf: vi.fn(),
}))
vi.mock("../src/prove/offscreen/client", () => ({ ensureProvingDocument: vi.fn(async () => undefined) }))

let receive: (report: QueueReport, sender: unknown, reply: (value: unknown) => void) => unknown
const send = (report: QueueReport) => new Promise<unknown>((reply) => receive(report, {}, reply))

beforeEach(() => {
  vi.clearAllMocks()
  const stored = new Map<string, unknown>()
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ invoiceTree: "configured", testMode: true }))))
  vi.stubGlobal("chrome", {
    storage: { local: {
      get: async (keys: string | string[] | null) => Object.fromEntries(
        (keys === null ? [...stored.keys()] : Array.isArray(keys) ? keys : [keys])
          .filter((key) => stored.has(key)).map((key) => [key, stored.get(key)]),
      ),
      set: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, value) },
      remove: async (keys: string | string[]) => { for (const key of Array.isArray(keys) ? keys : [keys]) stored.delete(key) },
      getKeys: async () => [...stored.keys()],
    } },
    alarms: { create: vi.fn(), clear: vi.fn() },
    runtime: { sendMessage: vi.fn(async () => undefined), onMessage: { addListener: (listener: typeof receive) => { receive = listener } } },
  })
  serveProvingQueue()
})
afterEach(() => vi.unstubAllGlobals())

const partial = {
  id: "invoice", leaves: [],
  attachment: { objects: { proved: false, refusal: "node 8's /Resources is not inline; the proof reads inline resources" } },
} as unknown as StoredProof

async function saved(pdfRevision?: number, proof = partial): Promise<ProofJob> {
  const job = await enqueueProof("invoice")
  const done: ProofJob = { ...job, status: "done", pdfRevision, resultBytes: 100 }
  await writeJob(done)
  await writeResult(proof)
  vi.mocked(signedBodyFor).mockClear()
  return done
}

describe("saved PDF proof refresh", () => {
  it("replaces an older partial PDF result and removes its stored refusal", async () => {
    const old = await saved()
    expect(needsProofRefresh(old, partial)).toBe(true)
    const job = await enqueueProof("invoice")
    expect(job.status).toBe("queued")
    expect(job.pdfRevision).toBe(PDF_PROOF_REVISION)
    expect(await readResult("invoice")).toBeNull()
    expect(signedBodyFor).toHaveBeenCalledTimes(1)
  })

  it("refreshes a v2 proof even when the stored revision was relabelled as current", async () => {
    const legacy = { ...partial, format: "pdf-bound-v2" } as unknown as StoredProof
    const old = await saved(PDF_PROOF_REVISION, legacy)
    expect(needsProofRefresh(old, legacy)).toBe(true)
    expect((await enqueueProof("invoice")).status).toBe("queued")
    expect(await readResult("invoice")).toBeNull()
  })

  it("coalesces two pages refreshing the same saved result", async () => {
    await saved()
    const [a, b] = await Promise.all([enqueueProof("invoice"), enqueueProof("invoice")])
    expect(a).toEqual(b)
    expect(signedBodyFor).toHaveBeenCalledTimes(1)
  })

  it("does not repeatedly restart a refusal from the current revision", async () => {
    const old = await saved(PDF_PROOF_REVISION)
    expect(needsProofRefresh(old, partial)).toBe(false)
    expect(needsProofRefresh(old, { ...partial, attachment: undefined })).toBe(false)
    expect(await enqueueProof("invoice")).toEqual(old)
    expect(signedBodyFor).not.toHaveBeenCalled()
  })

  it("keeps cached plain-text proofs and refreshes pre-attachment PDF results", async () => {
    const plain = { ...partial, attachment: null }
    const old = await saved(undefined, plain)
    expect(needsProofRefresh(old, plain)).toBe(false)
    expect(await enqueueProof("invoice")).toEqual(old)
    expect(needsProofRefresh(old, { ...partial, attachment: undefined })).toBe(true)
  })

  it("explicit retry replaces a current refusal", async () => {
    await saved(PDF_PROOF_REVISION)
    expect((await enqueueProof("invoice", true)).status).toBe("queued")
    expect(await readResult("invoice")).toBeNull()
  })
})

describe("where refreshed proofs run", () => {
  it("uses the browser by default without probing or sending the message to a service", async () => {
    await enqueueProof("invoice")
    const work = await send({ channel: PROVE_CHANNEL, kind: "take" }) as QueuedWork
    expect(work.prover).toEqual({ where: "local" })
    expect(work.via).toBe("default")
    expect((await readJob("invoice"))?.where).toBe("local")
    expect(fetch).not.toHaveBeenCalled()
  })

  it("uses a remote prover only when explicitly configured", async () => {
    const config = { where: "remote", baseUrl: "https://prover.example" }
    await chrome.storage.local.set({ "prover.config": config })
    await enqueueProof("invoice")
    const work = await send({ channel: PROVE_CHANNEL, kind: "take" }) as QueuedWork
    expect(work.prover).toEqual(config)
    expect(work.via).toBe("configured")
    expect(fetch).not.toHaveBeenCalled()
  })
})
