/**
 * Startup recovery — re-enqueue any jobs that were in-flight when the
 * process last exited. Running jobs are reset to pending since their
 * work was not completed.
 */

import { createLogger } from "@aztec/foundation/log"
import type { JobQueue } from "./JobQueue.js"
import type { SweepJobParams, ResweepJobParams, WithdrawJobParams } from "./JobQueue.js"
import type { BridgeService } from "./BridgeService.js"
import type { IRelayerStore } from "./db/IRelayerStore.js"
import { createSweepWorker, createResweepWorker, createWithdrawWorker } from "./jobWorkers.js"

export async function recoverIncompleteJobs(
  store: IRelayerStore,
  sweepQueue: JobQueue,
  withdrawQueue: JobQueue,
  bridgeService: BridgeService,
  feePaymentMethod: any,
  logger: ReturnType<typeof createLogger>,
): Promise<void> {
  const incompleteJobs = (await store.listJobs()).filter(
    (j) => j.status === "pending" || j.status === "running",
  )

  if (incompleteJobs.length === 0) return

  logger.info(`Recovering ${incompleteJobs.length} incomplete job(s) from store...`)

  for (const job of incompleteJobs) {
    if (job.status === "running") {
      await store.updateJob(job.id, { status: "pending" })
      job.status = "pending"
      logger.info(`Reset running job ${job.id} (${job.type}) to pending`)
    }

    const queue = job.type === "withdraw" ? withdrawQueue : sweepQueue
    // Do NOT call store.addJob — the job already exists in Postgres.
    // Only load into the in-memory map for the queue to pick up.
    queue.addJob(job)

    if (job.type === "sweep") {
      const p = job.params as SweepJobParams
      queue.enqueue(
        job.id,
        createSweepWorker(job.id, p, bridgeService, store, queue, feePaymentMethod),
      )
    } else if (job.type === "resweep") {
      const p = job.params as ResweepJobParams
      queue.enqueue(
        job.id,
        createResweepWorker(job.id, p, bridgeService, store, queue, feePaymentMethod),
      )
    } else {
      const p = job.params as WithdrawJobParams
      queue.enqueue(job.id, createWithdrawWorker(p, bridgeService))
    }
  }
}
