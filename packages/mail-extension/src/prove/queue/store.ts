/**
 * The proving queue, in `chrome.storage.local`.
 *
 * A tree takes minutes and every context that could hold it in memory goes away: the pay page is a
 * tab the reader closes, and the service worker is killed after ~30s idle. So a job, its progress
 * and its finished proof live here, and a reopened page reads the run it left.
 *
 * The proving document cannot use this file. `chrome.storage` is undefined there — measured, and
 * the only extensions API an offscreen document gets is `chrome.runtime` — so the document reports
 * over `runtime` and the worker writes what it hears. See `../offscreen/protocol.ts`.
 */

import type { AttachmentProof } from "../attachment"
import type { ProverVia } from "../prover"
import type { InvoiceProof } from "../pipeline"
import type { ProbeResult } from "../offscreen/protocol"

/** Bump when PDF planning or admitted circuits change. This is cache policy, not proof evidence. */
export const PDF_PROOF_REVISION = 4

export const INDEX_KEY = "prove.index"
export const ENV_KEY = "prove.env"
export const jobKey = (id: string) => `prove.job.${id}`
export const resultKey = (id: string) => `prove.result.${id}`
const bodyKey = (id: string) => `prove.body.${id}`
const headersKey = (id: string) => `prove.headers.${id}`

/**
 * Finished proofs kept, oldest dropped first.
 *
 * A leaf is 410 proof fields plus a claim: 84 KB for a two-chunk proof, 323 KB at the eleven-leaf
 * ceiling, against `storage.local`'s 10 MB. Six is a working set, not a budget.
 */
const KEEP_RESULTS = 6

/** Records kept at all, finished or not. */
const KEEP_JOBS = 30

export type ProofStatus = "queued" | "running" | "done" | "failed"

/** One invoice's place in the queue. Small, because it is rewritten on every leaf. */
export interface ProofJob {
  /** The Gmail message id. One job per message, so pressing Prove twice reattaches. */
  id: string
  status: ProofStatus
  /** PDF compatibility revision requested by this run; absent on older saved jobs. */
  pdfRevision?: number
  bytes: number
  /** `bh=` from the signature that verified, so a cached proof is held against its own message. */
  bodyHash: string | null
  /** Leaves finished, and how many there are. Total is 0 until the document has planned. */
  done: number
  total: number
  /** Where the run has got to, or the last thing said about the job once it is settled. */
  note: string
  /** Runs started. A document Chrome closed mid-proof leaves a job to be picked up again. */
  attempts: number
  enqueuedAt: number
  startedAt: number | null
  finishedAt: number | null
  /** When the proving document was last heard from about this job. Stale means it is gone. */
  beatAt: number
  error: string | null
  /** What the stored proof costs in storage. */
  resultBytes: number
  /** Which prover the run went to. Absent on a job taken before the choice existed. */
  where?: "local" | "remote"
  /** How that prover was chosen. Absent on a job taken before discovery existed. */
  via?: ProverVia
  /** Why a prover the keeper found did not take the job, when the browser proved it instead. */
  fallbackReason?: string
  /** The service's job, once it has taken this one. A cancel is sent there. */
  remote?: { id: string; baseUrl: string }
}

/** An `InvoiceProof` filed under its message. `attachment` is absent on proofs made before the lanes ran. */
export type StoredProof = Omit<InvoiceProof, "attachment"> & {
  id: string
  attachment?: AttachmentProof | null
}

/** Older PDF runs, including saved refusals, are replaced once after a proof update. */
export function needsProofRefresh(job: ProofJob, proof: StoredProof | null): boolean {
  if (job.status !== "done" || proof === null) return false
  return proof.attachment !== null && (
    job.pdfRevision !== PDF_PROOF_REVISION ||
    (proof.format !== undefined && proof.format !== "pdf-bound-v3")
  )
}

export async function readIndex(): Promise<string[]> {
  const stored = await chrome.storage.local.get(INDEX_KEY)
  return (stored[INDEX_KEY] as string[] | undefined) ?? []
}

export async function readJob(id: string): Promise<ProofJob | null> {
  const stored = await chrome.storage.local.get(jobKey(id))
  return (stored[jobKey(id)] as ProofJob | undefined) ?? null
}

/** The queue in the order it was asked for. */
export async function readJobs(): Promise<ProofJob[]> {
  const index = await readIndex()
  if (index.length === 0) return []
  const stored = await chrome.storage.local.get(index.map(jobKey))
  return index
    .map((id) => stored[jobKey(id)] as ProofJob | undefined)
    .filter((j) => j !== undefined)
}

export async function writeJob(job: ProofJob): Promise<ProofJob> {
  await chrome.storage.local.set({ [jobKey(job.id)]: job })
  return job
}

/**
 * One job's own key, never the index, so progress from the document cannot lose an enqueue racing
 * it from the worker.
 */
export async function patchJob(id: string, patch: Partial<ProofJob>): Promise<ProofJob | null> {
  const job = await readJob(id)
  if (!job) return null
  return writeJob({ ...job, ...patch })
}

export async function enqueueJob(
  job: ProofJob,
  bodyBase64: string,
  headers: string,
): Promise<ProofJob> {
  const index = await readIndex()
  const kept = [...index.filter((id) => id !== job.id), job.id].slice(-KEEP_JOBS)
  await chrome.storage.local.set({
    [bodyKey(job.id)]: bodyBase64,
    [headersKey(job.id)]: headers,
    [jobKey(job.id)]: job,
    // Invalidate the old result atomically with publishing the replacement job.
    [resultKey(job.id)]: null,
  })
  // Last, and its own write: the index is what wakes a listening document.
  await chrome.storage.local.set({ [INDEX_KEY]: kept })
  return job
}

export async function readBody(id: string): Promise<string | null> {
  const stored = await chrome.storage.local.get(bodyKey(id))
  return (stored[bodyKey(id)] as string | undefined) ?? null
}

export async function readHeaders(id: string): Promise<string> {
  const stored = await chrome.storage.local.get(headersKey(id))
  return (stored[headersKey(id)] as string | undefined) ?? ""
}

/** Once proved, the body has no further use and is the largest thing a job holds. */
export async function dropBody(id: string): Promise<void> {
  await chrome.storage.local.remove([bodyKey(id), headersKey(id)])
}

export async function readResult(id: string): Promise<StoredProof | null> {
  const stored = await chrome.storage.local.get(resultKey(id))
  return (stored[resultKey(id)] as StoredProof | undefined) ?? null
}

/** Returns what it cost, which is the figure worth showing beside a cached proof. */
export async function writeResult(proof: StoredProof): Promise<number> {
  await chrome.storage.local.set({ [resultKey(proof.id)]: proof })
  return JSON.stringify(proof).length
}

/** Drops the oldest proofs beyond `KEEP_RESULTS`, and anything an index no longer names. */
export async function pruneResults(): Promise<void> {
  const index = await readIndex()
  const jobs = await readJobs()
  const proved = jobs.filter((job) => job.status === "done").map((job) => job.id)
  const stale = proved.slice(0, Math.max(0, proved.length - KEEP_RESULTS))
  const orphans = (await storedKeys()).filter(
    (key) =>
      (key.startsWith("prove.result.") || key.startsWith("prove.body.")) &&
      !index.includes(key.slice(key.lastIndexOf(".") + 1)),
  )
  const drop = [...stale.map(resultKey), ...stale.map(bodyKey), ...orphans]
  if (drop.length > 0) await chrome.storage.local.remove(drop)
  for (const id of stale)
    await patchJob(id, { resultBytes: 0, note: "proof dropped to save space" })
}

/** Names only: `get(null)` would read every stored proof back to find out what it is called. */
async function storedKeys(): Promise<string[]> {
  const area = chrome.storage.local as typeof chrome.storage.local & {
    getKeys?: () => Promise<string[]>
  }
  return area.getKeys ? area.getKeys() : Object.keys(await area.get(null))
}

export async function readEnv(): Promise<ProbeResult | null> {
  const stored = await chrome.storage.local.get(ENV_KEY)
  return (stored[ENV_KEY] as ProbeResult | undefined) ?? null
}

export async function writeEnv(env: ProbeResult): Promise<void> {
  await chrome.storage.local.set({ [ENV_KEY]: env })
}
