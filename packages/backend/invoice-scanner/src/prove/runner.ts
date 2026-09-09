/**
 * The background proof queue.
 *
 * A 9M-gate proof takes minutes, so nothing in the pay path waits on one: a click queues a job, the
 * runner works through the queue, and the digest reads the state. One proof at a time — the cost is
 * CPU on the prover host, and a second concurrent proof buys latency nobody is waiting on.
 *
 * The message is the constraint that shapes the rest. It is re-fetched from Gmail when the job runs
 * and dropped when it ends, so a job that dies mid-proof has nothing to resume from: it goes back
 * to the queue having already spent its attempt, and a job that keeps failing stops and says why.
 *
 * The proof itself is held in memory, like the claim links beside it: a restart costs a re-proof
 * and never money. The row keeps the amount, the currency and a reference to the proof.
 */

import { randomUUID } from "node:crypto"

import { GmailApiError } from "../gmail/errors.js"
import type { MailCoreOps } from "../scan/mailCoreOps.js"
import type {
  EnqueueProofOutcome,
  PgInvoiceStore,
  ProofJobRecord,
} from "../store/PgInvoiceStore.js"
import { candidateAnchors } from "./anchors.js"
import { messageForProving, type RawMessageSource } from "./message.js"
import { provenTotal } from "./publicInputs.js"
import { ProveFailure, type ProverClient } from "./proverClient.js"

/** Three tries at a transient failure. Past that the job is a fault to look at, not one to repeat. */
const DEFAULT_MAX_ATTEMPTS = 3

/** How many finished proofs stay reachable. Bounded because they are field arrays, not references. */
const DEFAULT_HELD_PROOFS = 64

export type ProofRunnerEvent =
  | { event: "proof.queued"; tenantId: string; messageId: string; jobId: string }
  | { event: "proof.started"; tenantId: string; messageId: string; jobId: string; attempt: number }
  | {
      event: "proof.proven"
      tenantId: string
      messageId: string
      jobId: string
      ms: number
      /** Which gateway repair the body needed, and whether the candidate hint went with it. */
      repair: string | null
      anchored: boolean
    }
  | {
      event: "proof.retry"
      tenantId: string
      messageId: string
      jobId: string
      attempt: number
      reason: string
    }
  | { event: "proof.failed"; tenantId: string; messageId: string; jobId: string; reason: string }
  | { event: "proof.released"; count: number }
  | { event: "proof.aborted"; reason: string }

/** One JSON object a line, like the scan loop's: a stuck queue is filtered for, never read for. */
export const jsonProofReporter = (event: ProofRunnerEvent): void => {
  console.log(JSON.stringify({ at: new Date().toISOString(), ...event }))
}

export interface HeldProof {
  proof: string[]
  publicInputs: Record<string, string>
  provenAt: Date
}

export interface ProofHolder {
  put(reference: string, proof: HeldProof): void
  get(reference: string): HeldProof | null
}

/** Oldest out first. A dropped proof is one to re-prove, which is why nothing depends on it staying. */
export function memoryProofHolder(max = DEFAULT_HELD_PROOFS): ProofHolder {
  const held = new Map<string, HeldProof>()
  return {
    put(reference, proof) {
      held.set(reference, proof)
      for (const key of held.keys()) {
        if (held.size <= max) break
        held.delete(key)
      }
    },
    get: (reference) => held.get(reference) ?? null,
  }
}

/** The store, as the runner uses it. A narrowing of the real one, so a moved signature fails here. */
export type ProofJobStore = Pick<
  PgInvoiceStore,
  | "enqueueProof"
  | "proofJob"
  | "latestProofJob"
  | "claimProofJob"
  | "finishProofJob"
  | "failProofJob"
  | "requeueProofJob"
  | "releaseStrandedProofJobs"
>

export interface ProofRunnerDeps {
  store: ProofJobStore
  /** Where the raw message comes from at prove time. Nothing else in this lane holds one. */
  messages: RawMessageSource
  mail: Pick<MailCoreOps, "repairGatewayBodyHash">
  prover: ProverClient
  proofs?: ProofHolder
  maxAttempts?: number
  newId?: () => string
  report?: (event: ProofRunnerEvent) => void
}

export interface ProofRunner {
  /** Queue a proof, or join the one already running for this invoice. */
  enqueue(tenantId: string, gmailMessageId: string): Promise<EnqueueProofOutcome>
  job(tenantId: string, id: string): Promise<ProofJobRecord | null>
  /** Pick up whatever a previous process left mid-proof, then start working. */
  start(): Promise<void>
  /** Resolves when the queue is empty and nothing is in flight. */
  idle(): Promise<void>
  stop(): Promise<void>
  /** The proof behind a reference, while it is still held. */
  proof(reference: string): HeldProof | null
}

/**
 * Whether the same job would be worth running again. A prover that is down, rate limited or busy is
 * a wait; a refusal about these bytes — a mismatched anchor, an unverifiable signature, a body with
 * no payable total — will refuse identically forever.
 */
function classify(err: unknown): { reason: string; retryable: boolean } {
  if (err instanceof ProveFailure) return { reason: err.message, retryable: err.retryable }
  if (err instanceof GmailApiError) {
    return { reason: `gmail refused: ${err.status}`, retryable: err.retryable }
  }
  return { reason: err instanceof Error ? err.message : String(err), retryable: true }
}

export function createProofRunner(deps: ProofRunnerDeps): ProofRunner {
  const proofs = deps.proofs ?? memoryProofHolder()
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  const report = deps.report ?? jsonProofReporter
  const newId = deps.newId ?? randomUUID
  let inFlight: Promise<void> | null = null
  let stopped = false

  /** Never rejects: a job that blew up must not take the queue behind it with it. */
  const runOne = async (job: ProofJobRecord): Promise<void> => {
    const started = Date.now()
    report({
      event: "proof.started",
      tenantId: job.tenantId,
      messageId: job.gmailMessageId,
      jobId: job.id,
      attempt: job.attempts,
    })
    try {
      // Held only from here to the end of this call.
      const message = await messageForProving(deps.messages, deps.mail, job.gmailMessageId)
      const anchors = candidateAnchors(message.bytes, Math.floor(Date.now() / 1000))
      const response = await deps.prover.prove({ message: message.bytes, anchors })
      const total = provenTotal(response)
      proofs.put(total.proofRef, {
        proof: response.proof,
        publicInputs: response.publicInputs,
        provenAt: new Date(),
      })
      await deps.store.finishProofJob(job.id, total)
      report({
        event: "proof.proven",
        tenantId: job.tenantId,
        messageId: job.gmailMessageId,
        jobId: job.id,
        ms: Date.now() - started,
        repair: message.repair,
        anchored: anchors !== undefined,
      })
    } catch (err) {
      const { reason, retryable } = classify(err)
      try {
        if (retryable && job.attempts < maxAttempts) {
          await deps.store.requeueProofJob(job.id)
          report({
            event: "proof.retry",
            tenantId: job.tenantId,
            messageId: job.gmailMessageId,
            jobId: job.id,
            attempt: job.attempts,
            reason,
          })
          return
        }
        await deps.store.failProofJob(job.id, reason)
        report({
          event: "proof.failed",
          tenantId: job.tenantId,
          messageId: job.gmailMessageId,
          jobId: job.id,
          reason,
        })
      } catch (storeErr) {
        // The store is down. The job stays 'proving' and the next start releases it.
        report({ event: "proof.aborted", reason: String(storeErr) })
      }
    }
  }

  const pump = (): Promise<void> => {
    if (inFlight) return inFlight
    const pass = (async () => {
      while (!stopped) {
        let job: ProofJobRecord | null
        try {
          job = await deps.store.claimProofJob()
        } catch (err) {
          report({ event: "proof.aborted", reason: String(err) })
          return
        }
        if (!job) return
        await runOne(job)
      }
    })()
    inFlight = pass.finally(() => {
      inFlight = null
    })
    return inFlight
  }

  return {
    async enqueue(tenantId, gmailMessageId) {
      const outcome = await deps.store.enqueueProof(tenantId, gmailMessageId, newId())
      if (outcome.result === "queued") {
        report({
          event: "proof.queued",
          tenantId,
          messageId: gmailMessageId,
          jobId: outcome.job.id,
        })
      }
      // Also on a join: a queue whose pump died on a store error starts moving again on the next
      // click rather than waiting for a restart.
      if (outcome.result !== "unknown-invoice") void pump()
      return outcome
    },

    job: (tenantId, id) => deps.store.proofJob(tenantId, id),

    async start() {
      const released = await deps.store.releaseStrandedProofJobs()
      if (released > 0) report({ event: "proof.released", count: released })
      void pump()
    },

    async idle() {
      while (inFlight) await inFlight
    },

    async stop() {
      stopped = true
      await inFlight
    },

    proof: (reference) => proofs.get(reference),
  }
}
