/**
 * Generic async job queue with bounded concurrency.
 *
 * Enqueue a job function by ID. Up to `concurrency` jobs run at once.
 * Each worker picks up pending jobs and runs them sequentially within
 * its slot; workers are pure async (no threads).
 */

export type JobStatus = "pending" | "running" | "done" | "failed"

export interface Job {
  id: string
  type: "sweep" | "withdraw" | "sweep-stealth"
  status: JobStatus
  params: Record<string, unknown>
  result?: unknown
  error?: string
  createdAt: number
  updatedAt: number
}

export class JobQueue {
  private jobs = new Map<string, Job>()
  private queue: string[] = [] // pending job ids in order
  private activeWorkers = 0
  private readonly concurrency: number

  constructor(concurrency: number) {
    this.concurrency = concurrency
  }

  /**
   * Register a job record and enqueue a function to run for it.
   * The job must already be added via addJob() before calling this.
   */
  enqueue(id: string, fn: () => Promise<unknown>): void {
    this.queue.push(id)
    this.drain()

    // Kick off fn once a worker slot is free
    void this.runWhenReady(id, fn)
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

    job.status = "running"
    job.updatedAt = Date.now()

    try {
      const result = await fn()
      job.status = "done"
      job.result = result
    } catch (err) {
      job.status = "failed"
      job.error = err instanceof Error ? err.message : String(err)
    } finally {
      job.updatedAt = Date.now()
      this.activeWorkers--
    }
  }

  private drain(): void {
    // No-op: runWhenReady handles its own slot-waiting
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
}
