/**
 * Invoice jobs, in memory, proved one at a time.
 *
 * A tree is minutes, so the caller gets an id and polls. One at a time because a tree already
 * spreads its proofs over every worker; a second in flight would only share them. A job is keyed
 * on the bytes it proves, so a
 * caller that lost its place reattaches to the run instead of starting another. The message is
 * dropped the moment the run settles; the finished tree waits a while to be collected, then goes.
 */

import { HttpError } from "../httpError.js"
import { log } from "../logging.js"
import type { InvoicePipeline, InvoiceProof, InvoiceProgress } from "./pipeline.js"
import type { RemoteInvoiceJob } from "../../../../mail-extension/src/prove/node.js"

export type InvoiceJob = RemoteInvoiceJob

interface Held {
  view: InvoiceJob
  key: string
  input: { body: Uint8Array; headers: string } | null
  createdAt: number
  settledAt: number | null
}

export interface InvoiceJobsOptions {
  /** Jobs held at once, running or waiting. Over it, 429. */
  maxQueued: number
  /** Wall clock for one tree. A job past it is failed; the proof it was running still finishes. */
  timeoutMs: number
  /** How long a settled job stays readable. */
  resultTtlMs: number
  now?: () => number
}

export class InvoiceJobs {
  private readonly held = new Map<string, Held>()
  private pumping = false
  private readonly now: () => number

  constructor(
    private readonly prove: InvoicePipeline,
    private readonly options: InvoiceJobsOptions,
  ) {
    this.now = options.now ?? Date.now
  }

  /** Running or waiting. */
  get depth(): number {
    return [...this.held.values()].filter((h) => h.settledAt === null).length
  }

  /**
   * The job for these bytes: the one already held, or a new one at the back of the queue. A
   * cancelled job is not reattached to; asking again after a cancel is asking for a fresh run.
   */
  submit(key: string, body: Uint8Array, headers: string): { job: InvoiceJob; created: boolean } {
    this.sweep()
    const existing = [...this.held.values()].find((h) => h.key === key && !isCancelled(h.view))
    if (existing) return { job: existing.view, created: false }
    if (this.depth >= this.options.maxQueued) {
      throw new HttpError(429, "the prover is busy", {
        details: { reason: "prover_busy" },
        retryAfterSec: 60,
      })
    }
    const view: InvoiceJob = {
      id: crypto.randomUUID(),
      status: "queued",
      done: 0,
      total: 0,
      stage: null,
      error: null,
      proof: null,
    }
    this.held.set(view.id, {
      view,
      key,
      input: { body, headers },
      createdAt: this.now(),
      settledAt: null,
    })
    const bytes = body.byteLength
    const ahead = [...this.held.values()].filter(
      (h) => h.view.status !== "done" && h !== this.held.get(view.id),
    ).length
    log("invoice queued", { job: tag(view.id), bytes, ahead })
    void this.pump()
    return { job: view, created: true }
  }

  get(id: string): InvoiceJob | null {
    this.sweep()
    return this.held.get(id)?.view ?? null
  }

  /**
   * Fails a job as cancelled. A queued job never runs. A running one keeps the CPU until its tree
   * ends, since a proof in a worker cannot be interrupted, and that tree is then dropped.
   */
  cancel(id: string): InvoiceJob | null {
    this.sweep()
    const held = this.held.get(id)
    if (!held) return null
    const { status } = held.view
    if (status === "queued" || status === "running") {
      log("invoice cancelled", { job: tag(id), running: status === "running" })
      held.view.status = "failed"
      held.view.error = "cancelled"
      held.input = null
      if (status === "queued") held.settledAt = this.now()
    }
    return held.view
  }

  private async pump(): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    try {
      for (;;) {
        const next = [...this.held.values()].find((h) => h.view.status === "queued")
        if (!next) break
        await this.run(next)
      }
    } finally {
      this.pumping = false
    }
  }

  private async run(held: Held): Promise<void> {
    const input = held.input!
    held.input = null
    held.view.status = "running"
    const started = this.now()
    const job = tag(held.view.id)
    log("invoice started", { job, waited: started - held.createdAt })
    const progress = (p: InvoiceProgress) => {
      const moved = p.stage !== held.view.stage || p.done !== held.view.done
      held.view.done = p.done
      held.view.total = p.total
      held.view.stage = p.stage
      if (moved)
        log("invoice progress", {
          job,
          stage: p.stage,
          done: p.done,
          total: p.total,
          ms: this.now() - started,
        })
    }

    let timer: NodeJS.Timeout | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new HttpError(504, "proving timed out", { details: { reason: "prove_timeout" } })),
        this.options.timeoutMs,
      )
    })
    const running = this.prove(input.body, input.headers, progress)
    try {
      const proof: InvoiceProof = await Promise.race([running, deadline])
      if (held.view.status !== "running") {
        log("invoice dropped", { job, ms: this.now() - started })
        return
      }
      held.view.status = "done"
      held.view.proof = proof
      held.view.done = proof.leaves.length
      held.view.total = proof.leaves.length
      log("invoice proved", { job, ms: this.now() - started, leaves: proof.leaves.length })
    } catch (error) {
      if (held.view.status !== "running") return
      held.view.status = "failed"
      held.view.error = error instanceof Error ? error.message : String(error)
      log("invoice failed", {
        job,
        ms: this.now() - started,
        kind: error instanceof Error ? error.name : typeof error,
      })
    } finally {
      clearTimeout(timer)
      held.settledAt = this.now()
    }
    // A proof that outran its deadline is still on the CPU; the next job waits for it.
    await running.catch(() => undefined)
  }

  private sweep(): void {
    for (const [id, held] of this.held) {
      if (held.settledAt !== null && this.now() - held.settledAt > this.options.resultTtlMs) {
        this.held.delete(id)
      }
    }
  }
}

const isCancelled = (view: InvoiceJob): boolean =>
  view.status === "failed" && view.error === "cancelled"

/** Enough of a job id to follow it through the log. */
const tag = (id: string): string => id.slice(0, 8)
