/**
 * `@obsidion/invoice-prover` over HTTP.
 *
 * Two shapes. `createRemoteProver` is one POST carrying the whole message for the monolithic
 * circuit. `proveInvoiceRemotely` is the queue's path: the signed body goes up, the service proves
 * the same leaves and lanes the proving document would, and the finished tree comes back down
 * through polling, because it is minutes of work.
 */

import { encodeBase64 } from "@obsidion/mail-core"
import { STAGES, type ProveStage } from "./offscreen/protocol"
import type { InvoiceProgress, InvoiceProof } from "./pipeline"
import { ProveFailure, type ProofResponse, type ProverTransport } from "./prover"

/** Wall clock for one call. Longer than the prover's own proof timeout, so it never cuts one short. */
const DEFAULT_TIMEOUT_MS = 600_000

export interface RemoteProverOptions {
  /** Origin of the prover service. `/prove` is appended. */
  baseUrl: string
  /** The prover's bearer token. Absent only where the prover runs in test mode. */
  authToken?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

/** Rate limiting and a prover that is up but has no circuit are both "come back", not "give up". */
const retryableStatus = (status: number): boolean => status === 429 || status >= 500

const hostOf = (baseUrl: string): string => new URL(baseUrl).host

/** What a prover that did not answer is called: the host, and the wait where it ran out. */
function unreachable(baseUrl: string, error: unknown, timeoutMs: number): ProveFailure {
  const timedOut = error instanceof Error && error.name === "TimeoutError"
  const wait = timedOut ? ` within ${Math.round(timeoutMs / 1000)}s` : ""
  return new ProveFailure(`the prover at ${hostOf(baseUrl)} did not answer${wait}`, true)
}

/**
 * A refusal in the prover's own words: `answered 503 circuit_unavailable: the invoice circuits are
 * not on this host`. The reader can act on the status and the reason; a bare status could not be
 * told from a prover that is simply gone.
 */
function refused(baseUrl: string, response: Response, body: unknown): ProveFailure {
  const said = body as { error?: string; reason?: string } | undefined
  const reason = said?.reason ? ` ${said.reason}` : ""
  const detail = said?.error ?? response.statusText
  return new ProveFailure(
    `the prover at ${hostOf(baseUrl)} answered ${response.status}${reason}: ${detail}`,
    retryableStatus(response.status),
    response.status,
  )
}

export function createRemoteProver(options: RemoteProverOptions): ProverTransport {
  const call = options.fetchImpl ?? fetch
  const url = new URL("/prove", options.baseUrl).toString()
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  return {
    async prove({ message, anchors }) {
      let response: Response
      try {
        response = await call(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(options.authToken ? { authorization: `Bearer ${options.authToken}` } : {}),
          },
          body: JSON.stringify({
            message: encodeBase64(message),
            ...(anchors ? { anchors } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (error) {
        throw unreachable(options.baseUrl, error, timeoutMs)
      }

      const body: unknown = await response.json().catch(() => undefined)
      if (!response.ok) throw refused(options.baseUrl, response, body)
      return readProof(body)
    },
  }
}

function readProof(body: unknown): ProofResponse {
  const proof = body as Partial<ProofResponse> | undefined
  const inputs = proof?.publicInputs
  if (
    typeof proof?.now !== "number" ||
    !Array.isArray(proof.proof) ||
    !Array.isArray(proof.publicInputFields) ||
    !inputs ||
    typeof inputs !== "object"
  ) {
    throw new ProveFailure("the prover answered with no proof", false)
  }
  return {
    now: proof.now,
    proof: proof.proof,
    publicInputFields: proof.publicInputFields,
    publicInputs: inputs,
  }
}

// ---- the invoice tree, proved by the service ---------------------------------------------------

export type RemoteInvoiceStatus = "queued" | "running" | "done" | "failed"
export type RemoteInvoiceStage = ProveStage

/** `POST /prove/invoice`: what the queue holds for one message. */
export interface RemoteInvoiceRequest {
  /** The bytes `bh=` covers, canonicalised, base64. */
  body: string
  /** The header block as delivered, unfolded. The signature and the part boundaries are in it. */
  headers: string
  /** `bh=` from the signature that verified. A checked hint; the service re-verifies. */
  bodyHash: string | null
}

/** `GET /prove/invoice/:id`: one job, complete on every read. `proof` is set only once `done`. */
export interface RemoteInvoiceJob {
  id: string
  status: RemoteInvoiceStatus
  done: number
  total: number
  stage: RemoteInvoiceStage | null
  error: string | null
  proof: InvoiceProof | null
}

export interface RemoteInvoiceOptions extends RemoteProverOptions {
  pollMs?: number
  /** Told the service's id for the job as soon as it has one. */
  onJob?: (remoteId: string) => void
}

/** A tree is minutes; the service's own timeout is the one that ends a stuck job before this does. */
const INVOICE_TIMEOUT_MS = 30 * 60_000
const POLL_MS = 3_000

/**
 * Hands the service a job and waits it out, reporting progress the way the local pipeline does.
 *
 * The job is keyed by the service on the bytes themselves, so a document that dies mid-poll and
 * asks again reattaches to the run rather than starting a second one.
 */
export async function proveInvoiceRemotely(
  options: RemoteInvoiceOptions,
  request: RemoteInvoiceRequest,
  onProgress?: (progress: InvoiceProgress) => void,
): Promise<InvoiceProof> {
  const call = options.fetchImpl ?? fetch
  const base = new URL("/prove/invoice", options.baseUrl).toString()
  const deadline = Date.now() + (options.timeoutMs ?? INVOICE_TIMEOUT_MS)
  const pollMs = options.pollMs ?? POLL_MS
  const headers = {
    ...(options.authToken ? { authorization: `Bearer ${options.authToken}` } : {}),
  }

  const host = hostOf(options.baseUrl)
  const started = await callJob(call, options.baseUrl, base, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(request),
  })

  options.onJob?.(started.id)

  let job = started
  while (job.status !== "done" && job.status !== "failed") {
    if (Date.now() > deadline) {
      throw new ProveFailure(`the prover at ${host} took too long`, true)
    }
    onProgress?.({ done: job.done, total: job.total, stage: job.stage ?? STAGES.starting })
    await new Promise((resolve) => setTimeout(resolve, pollMs))
    job = await callJob(call, options.baseUrl, `${base}/${encodeURIComponent(job.id)}`, {
      headers,
    })
  }
  if (job.status === "failed" || !job.proof) {
    throw new ProveFailure(
      `the prover at ${host} stopped: ${job.error ?? "it answered with no proof"}`,
      false,
    )
  }
  onProgress?.({ done: job.done, total: job.total, stage: STAGES.closing })
  return job.proof
}

/**
 * `DELETE /prove/invoice/:id`. True when the service still held the job. A tree the service was
 * already proving runs to its end there and is dropped; the CPU is not given back.
 */
export async function cancelInvoiceRemotely(
  options: RemoteProverOptions,
  remoteId: string,
): Promise<boolean> {
  const call = options.fetchImpl ?? fetch
  const url = new URL(`/prove/invoice/${encodeURIComponent(remoteId)}`, options.baseUrl).toString()
  let response: Response
  try {
    response = await call(url, {
      method: "DELETE",
      headers: options.authToken ? { authorization: `Bearer ${options.authToken}` } : {},
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    })
  } catch (error) {
    throw unreachable(options.baseUrl, error, CALL_TIMEOUT_MS)
  }
  if (response.status === 404) return false
  if (!response.ok)
    throw refused(options.baseUrl, response, await response.json().catch(() => undefined))
  return true
}

const CALL_TIMEOUT_MS = 60_000

async function callJob(
  call: typeof fetch,
  baseUrl: string,
  url: string,
  init: RequestInit,
): Promise<RemoteInvoiceJob> {
  let response: Response
  try {
    response = await call(url, { ...init, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) })
  } catch (error) {
    throw unreachable(baseUrl, error, CALL_TIMEOUT_MS)
  }
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok) throw refused(baseUrl, response, body)
  const job = body as Partial<RemoteInvoiceJob> | undefined
  if (typeof job?.id !== "string" || typeof job.status !== "string") {
    throw new ProveFailure(`the prover at ${hostOf(baseUrl)} answered with no job`, false)
  }
  return {
    id: job.id,
    status: job.status,
    done: job.done ?? 0,
    total: job.total ?? 0,
    stage: job.stage ?? null,
    error: job.error ?? null,
    proof: job.proof ?? null,
  }
}
