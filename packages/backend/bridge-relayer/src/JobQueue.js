/**
 * Generic async job queue with bounded concurrency.
 *
 * Enqueue a job function by ID. Up to `concurrency` jobs run at once.
 * Each worker picks up pending jobs and runs them sequentially within
 * its slot; workers are pure async (no threads).
 */
import { createLogger } from "@aztec/foundation/log";
export class JobQueue {
    jobs = new Map();
    queue = []; // pending job ids in order
    activeWorkers = 0;
    concurrency;
    logger;
    store;
    constructor(concurrency, store) {
        this.concurrency = concurrency;
        this.store = store;
        this.logger = createLogger("JobQueue");
    }
    /**
     * Register a job record and enqueue a function to run for it.
     * The job must already be added via addJob() before calling this.
     */
    enqueue(id, fn) {
        this.queue.push(id);
        // Kick off fn once a worker slot is free
        void this.runWhenReady(id, fn).catch((err) => this.logger.error("Unexpected worker error for job " + id, err));
    }
    async runWhenReady(id, fn) {
        // Wait until there's a free worker slot
        while (this.activeWorkers >= this.concurrency) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        // Remove from pending queue
        const idx = this.queue.indexOf(id);
        if (idx !== -1)
            this.queue.splice(idx, 1);
        this.activeWorkers++;
        const job = this.jobs.get(id);
        if (!job) {
            this.activeWorkers--;
            return;
        }
        // Persist pending→running transition before mutating in-memory state so a
        // crash between the store write and the mutation doesn't lose the transition.
        await this.store.updateJob(id, { status: "running" });
        job.status = "running";
        job.updatedAt = Date.now();
        try {
            const result = await fn();
            await this.store.updateJob(id, { status: "done", result });
            job.status = "done";
            job.result = result;
        }
        catch (err) {
            const errorMessage = err instanceof Error ? err.message : String(err);
            await this.store.updateJob(id, { status: "failed", error: errorMessage });
            job.status = "failed";
            job.error = errorMessage;
            // Don't let failures stay silent — operators have no other visibility
            // into a stalled or thrown job. The full stack is intentionally
            // included rather than just the message.
            this.logger.error(`Job ${id} (${job.type}) failed`, err);
        }
        finally {
            job.updatedAt = Date.now();
            this.activeWorkers--;
        }
    }
    /** Add a job record to the store (before enqueuing). */
    addJob(job) {
        this.jobs.set(job.id, job);
    }
    getJob(id) {
        return this.jobs.get(id);
    }
    listJobs() {
        return Array.from(this.jobs.values());
    }
    /** Number of jobs currently executing. Used for graceful shutdown. */
    get runningCount() {
        return this.activeWorkers;
    }
}
//# sourceMappingURL=JobQueue.js.map