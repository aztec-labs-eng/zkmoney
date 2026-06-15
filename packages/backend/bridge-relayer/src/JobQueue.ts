/**
 * Generic async job queue with bounded concurrency.
 *
 * Enqueue a job function by ID. Up to `concurrency` jobs run at once.
 * Each worker picks up pending jobs and runs them sequentially within
 * its slot; workers are pure async (no threads).
 */

import type { Address, Hex } from "viem"
import { createLogger, type Logger } from "@aztec/foundation/log"
import type { IRelayerStore } from "./db/IRelayerStore.js"

export type JobStatus = "pending" | "running" | "done" | "failed"

/**
 * Sub-phase for sweep jobs while status === "running".
 * - "sweeping": L1 CREATE2 deploy + portal deposit in flight
 * - "claiming": L1 done, waiting for L1→L2 message + L2 claim
 */
// TODO: add the callbacks into the phases throughout the job
export type JobPhase = "sweeping" | "claiming" | "mining"

/**
 * Typed parameters for a stealth CREATE2 sweep+claim job.
 *
 * The L2 bridge's `claim(recipient, amount, shared_secret, message_leaf_index)`
 * recomputes the stealth tag internally from `(shared_secret, recipient)`, so
 * the job surface carries neither `stealthTag` nor `nonce`.
 */
export interface SweepJobParams {
  /** CREATE2 salt used to derive the stealth deposit address */
  salt: Hex
  /** Recipient hash from the stealth deposit scheme */
  recipientHash: Hex
  /** L1 refund address for failed sweeps */
  refundAddress: Address
  /** L2 recipient address (Aztec) as a string */
  recipient: string
  /** ECDH shared secret for stealth verification */
  sharedSecret: Hex
}

/**
 * Typed parameters for an L2→L1 withdrawal finalization job.
 */
export interface WithdrawJobParams {
  /** L2 block number containing the bridge `withdraw` tx that emitted the L2→L1 message */
  blockNumber: number
  /** Amount to withdraw (as string to survive JSON round-trip) */
  amount: string
  /** L1 recipient address */
  recipient: Address
  /** L2 claim transaction hash */
  l2TxHash: Hex
}

export type JobParams = SweepJobParams | WithdrawJobParams

export interface Job {
  id: string
  type: "sweep" | "withdraw"
  status: JobStatus
  phase?: JobPhase
  params: JobParams
  result?: unknown
  error?: string
  createdAt: number
  updatedAt: number
}

export class JobQueue {
  private jobs = new Map<string, Job>()
  private queue: string[] = [] // pending job ids in order
  private activeWorkers = 0
  private draining = false
  private readonly concurrency: number
  private readonly logger: Logger
  private readonly store: IRelayerStore
  private readonly onJobFailure?: (job: Job, err: unknown) => void

  constructor(
    concurrency: number,
    store: IRelayerStore,
    opts?: {
      /** Fired after a job fails (post store write). The relayer wires this to
       *  an oxide-manifest refresh: every TEE failure surfaces as a job
       *  failure, so this one seam covers both claim and withdraw paths
       *  without instrumenting each signer call site. Must not throw. */
      onJobFailure?: (job: Job, err: unknown) => void
    },
  ) {
    this.concurrency = concurrency
    this.store = store
    this.onJobFailure = opts?.onJobFailure
    this.logger = createLogger("JobQueue")
  }

  /**
   * Drain for an environment redeploy: queued NON-RUNNING jobs are marked
   * terminal in the persistent store (`failed` with the given reason — no new
   * status value, so nothing downstream needs a new case) and dropped from
   * the in-memory queue; the running job(s) finish normally. Marking the
   * store rows terminal is the load-bearing part: a row left `pending` would
   * be resumed by recoverIncompleteJobs after the supervisor restart and run
   * against the NEW environment with parameters from the old one.
   */
  async drain(reason: string): Promise<void> {
    this.draining = true
    const queued = [...this.queue]
    this.queue.length = 0
    for (const id of queued) {
      const job = this.jobs.get(id)
      if (!job || job.status !== "pending") continue
      await this.store.updateJob(id, { status: "failed", error: reason })
      job.status = "failed"
      job.error = reason
      job.updatedAt = Date.now()
      this.logger.warn(`Job ${id} (${job.type}) dropped in drain: ${reason}`)
    }
  }

  /**
   * Register a job record and enqueue a function to run for it.
   * The job must already be added via addJob() before calling this.
   */
  enqueue(id: string, fn: () => Promise<unknown>): void {
    this.queue.push(id)

    // Kick off fn once a worker slot is free
    void this.runWhenReady(id, fn).catch((err) =>
      this.logger.error("Unexpected worker error for job " + id, err),
    )
  }

  private async runWhenReady(id: string, fn: () => Promise<unknown>): Promise<void> {
    // Wait until there's a free worker slot
    while (this.activeWorkers >= this.concurrency) {
      await new Promise<void>((resolve) => setTimeout(resolve, 100))
    }

    // Remove from pending queue
    const idx = this.queue.indexOf(id)
    if (idx !== -1) this.queue.splice(idx, 1)

    this.activeWorkers++
    const job = this.jobs.get(id)
    if (!job) {
      this.activeWorkers--
      return
    }
    // A drain may have terminalized this job while it waited for a slot —
    // never start work on a job that is no longer pending.
    if (this.draining || job.status !== "pending") {
      this.activeWorkers--
      return
    }

    // Persist pending→running transition before mutating in-memory state so a
    // crash between the store write and the mutation doesn't lose the transition.
    await this.store.updateJob(id, { status: "running" })
    job.status = "running"
    job.updatedAt = Date.now()

    try {
      const result = await fn()
      await this.store.updateJob(id, { status: "done", result })
      job.status = "done"
      job.result = result
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err)
      await this.store.updateJob(id, { status: "failed", error: errorMessage })
      job.status = "failed"
      job.error = errorMessage
      // Don't let failures stay silent — operators have no other visibility
      // into a stalled or thrown job. The full stack is intentionally
      // included rather than just the message.
      this.logger.error(`Job ${id} (${job.type}) failed`, err)
      try {
        this.onJobFailure?.(job, err)
      } catch (hookErr) {
        this.logger.error("onJobFailure hook threw", hookErr)
      }
    } finally {
      job.updatedAt = Date.now()
      this.activeWorkers--
    }
  }

  /** Add a job record to the store (before enqueuing). */
  addJob(job: Job): void {
    this.jobs.set(job.id, job)
  }

  getJob(id: string): Job | undefined {
    return this.jobs.get(id)
  }

  listJobs(): Job[] {
    return Array.from(this.jobs.values())
  }

  /** Number of jobs currently executing. Used for graceful shutdown. */
  get runningCount(): number {
    return this.activeWorkers
  }
}
