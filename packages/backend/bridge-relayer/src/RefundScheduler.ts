/**
 * Refund Scheduler - Periodically checks for expired paylinks and refunds them.
 *
 * The scheduler runs on a configurable interval and:
 * 1. Queries RelayerState for paylinks past their untilClaimable time
 * 2. Executes L2 refund via L2Refunder (burns tokens on L2, emits L2→L1 message)
 * 3. Finalizes the L2→L1 withdrawal via BridgeService.withdrawFromL1
 * 4. Updates paylink status throughout the process
 */

import { createLogger, type Logger } from "@aztec/foundation/log"
import { relayerState } from "./RelayerState.js"
import type { L2toL1Refunder } from "./L2toL1Refunder.js"
import type { BridgeService } from "./BridgeService.js"
import type { PaylinkRecord } from "./RelayerState.js"

export interface RefundSchedulerConfig {
  /** How often to check for expired paylinks (ms). Default: 60000 (1 min) */
  checkIntervalMs?: number
}

export class RefundScheduler {
  private logger: Logger
  private intervalHandle: ReturnType<typeof setInterval> | null = null
  private isRunning = false
  private checkIntervalMs: number

  constructor(
    private l2toL1Refunder: L2toL1Refunder,
    private bridgeService: BridgeService,
    config?: RefundSchedulerConfig,
  ) {
    this.logger = createLogger("RefundScheduler")
    this.checkIntervalMs = config?.checkIntervalMs ?? 60_000
  }

  start(): void {
    if (this.intervalHandle) {
      this.logger.warn("Scheduler already running")
      return
    }
    this.logger.info(`Starting refund scheduler (interval: ${this.checkIntervalMs}ms)`)
    this.intervalHandle = setInterval(() => this.tick(), this.checkIntervalMs)
    // Run immediately on start
    this.tick()
  }

  stop(): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle)
      this.intervalHandle = null
      this.logger.info("Refund scheduler stopped")
    }
  }

  private async tick(): Promise<void> {
    if (this.isRunning) {
      this.logger.debug("Tick skipped — previous tick still running")
      return
    }

    this.isRunning = true
    try {
      const expired = relayerState.getExpiredPaylinks()
      if (expired.length === 0) {
        return
      }

      this.logger.info(`Found ${expired.length} expired paylink(s) to refund`)

      for (const record of expired) {
        await this.processRefund(record)
      }
    } catch (err) {
      this.logger.error(`Tick error: ${err}`)
    } finally {
      this.isRunning = false
    }
  }

  private async processRefund(record: PaylinkRecord): Promise<void> {
    this.logger.info(`Processing refund for paylink: ${record.paylinkAddress}`)

    try {
      // Mark as refunding
      relayerState.updatePaylink(record.paylinkAddress, { status: "refunding" })

      // Step 1: Execute L2 refund (burns tokens, creates L2→L1 message)
      const { txHash, blockNumber } = await this.l2toL1Refunder.refundPaylink(record)
      this.logger.info(`L2 refund tx: ${txHash}, block: ${blockNumber}`)

      // Step 2: Finalize L2→L1 withdrawal on L1
      this.logger.info(`Finalizing L1 withdrawal for ${record.l1SenderAddress}...`)
      await this.bridgeService.withdrawFromL1({
        blockNumber,
        amount: BigInt(record.amount),
        recipient: record.l1SenderAddress as `0x${string}`,
      })

      // Mark as refunded
      relayerState.updatePaylink(record.paylinkAddress, { status: "refunded" })
      this.logger.info(`Refund complete for paylink: ${record.paylinkAddress}`)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const stack = err instanceof Error ? err.stack : undefined
      this.logger.error(`Refund failed for ${record.paylinkAddress}: ${message}`)
      // Surface error so tests and logs show the real failure
      console.error(`[RefundScheduler] Refund failed for ${record.paylinkAddress}:`, message)
      if (stack) console.error(stack)
      relayerState.updatePaylink(record.paylinkAddress, { status: "failed" })
    }
  }
}
