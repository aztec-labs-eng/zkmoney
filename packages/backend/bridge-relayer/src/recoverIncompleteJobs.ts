/**
 * Startup recovery — re-enqueue any jobs that were in-flight when the
 * process last exited. Running jobs are reset to pending since their
 * work was not completed.
 */

import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createLogger } from "@aztec/foundation/log"
import type { JobQueue } from "./JobQueue.js"
import type { SweepJobParams, WithdrawJobParams } from "./JobQueue.js"
import type { BridgeService } from "./BridgeService.js"
import type { IRelayerStore } from "./db/IRelayerStore.js"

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

    const queue = job.type === "sweep" ? sweepQueue : withdrawQueue
    queue.addJob(job)

    if (job.type === "sweep") {
      const p = job.params as SweepJobParams
      queue.enqueue(job.id, async () => {
        const recipientAddress = AztecAddress.fromString(p.recipient)
        await bridgeService.registerBridgeContracts()
        const result = await bridgeService.processDeposit(
          p.salt,
          p.recipientHash,
          p.refundAddress,
          recipientAddress,
          {
            recipient: recipientAddress,
            sharedSecret: p.sharedSecret,
            stealthTag: p.stealthTag,
            nonce: BigInt(p.nonce),
          },
          feePaymentMethod,
          async (phase, partialResult) => {
            const current = queue.getJob(job.id)
            if (current) {
              current.phase = phase
              current.updatedAt = Date.now()
              if (partialResult) {
                current.result = { ...(current.result as object), ...partialResult }
              }
              await store.updateJob(job.id, { phase, result: current.result })
            }
          },
        )
        return {
          sweepTxHash: result.sweep.txHash,
          claimTxHash: result.claimReceipt
            ? result.claimReceipt.txHash.toString()
            : "(already-nullified)",
          claimAlreadyNullified: result.claimAlreadyNullified ?? false,
          amount: result.amount.toString(),
          depositAddress: result.sweep.depositAddress,
        }
      })
    } else {
      const p = job.params as WithdrawJobParams
      queue.enqueue(job.id, async () => {
        const txHash = await bridgeService.withdrawFromL1({
          blockNumber: p.blockNumber,
          amount: BigInt(p.amount),
          recipient: p.recipient,
          l2TxHash: p.l2TxHash,
        })
        return { recipient: p.recipient, amount: p.amount, txHash }
      })
    }
  }
}
