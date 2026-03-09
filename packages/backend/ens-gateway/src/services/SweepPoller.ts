/**
 * SweepPoller — Background balance checker for generated stealth addresses.
 *
 * Follows the RefundScheduler pattern (setInterval + isRunning concurrency guard).
 * On each tick: iterate all pending addresses, check ERC20 balanceOf,
 * and call the bridge-relayer's /sweep-stealth when funded.
 */

import { createPublicClient, http, erc20Abi, type PublicClient } from "viem"
import { foundry } from "viem/chains"

import StealthAddressStore from "../stores/StealthAddressStore.js"
import type { GatewayConfig } from "../utils/config.js"

export class SweepPoller {
  private intervalHandle: ReturnType<typeof setInterval> | null = null
  private isRunning = false
  private publicClient: PublicClient
  private config: GatewayConfig

  constructor(config: GatewayConfig) {
    this.config = config
    this.publicClient = createPublicClient({
      chain: foundry,
      transport: http(config.l1RpcUrl),
    }) as PublicClient
  }

  start(): void {
    if (this.intervalHandle) {
      console.warn("[SweepPoller] Already running")
      return
    }

    console.log(`[SweepPoller] Starting (interval: ${this.config.sweepPollInterval}ms)`)
    this.intervalHandle = setInterval(() => this.tick(), this.config.sweepPollInterval)
    // Run immediately on start
    this.tick()
  }

  stop(): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle)
      this.intervalHandle = null
      console.log("[SweepPoller] Stopped")
    }
  }

  private async tick(): Promise<void> {
    if (this.isRunning) return
    this.isRunning = true

    try {
      const pending = StealthAddressStore.getPendingAddresses()
      if (pending.length === 0) return

      for (const record of pending) {
        try {
          const balance = await this.checkBalance(record.depositAddress)
          if (balance > 0n) {
            console.log(
              `[SweepPoller] Balance detected at ${record.depositAddress}: ${balance} (user: ${record.username})`,
            )
            await this.triggerSweep(record)
          }
        } catch (err) {
          console.error(`[SweepPoller] Error checking ${record.depositAddress}:`, err)
        }
      }
    } catch (err) {
      console.error("[SweepPoller] Tick error:", err)
    } finally {
      this.isRunning = false
    }
  }

  private async checkBalance(depositAddress: `0x${string}`): Promise<bigint> {
    const balance = await this.publicClient.readContract({
      address: this.config.tokenAddress,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [depositAddress],
    })
    return balance
  }

  private async triggerSweep(
    record: (typeof StealthAddressStore)["prototype"] extends never
      ? never
      : ReturnType<typeof StealthAddressStore.getPendingAddresses>[number],
  ): Promise<void> {
    try {
      StealthAddressStore.updateStatus(record.depositAddress, "sweeping")

      const response = await fetch(`${this.config.relayerUrl}/sweep-stealth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          depositAddress: record.depositAddress,
          salt: record.salt,
          recipientHash: record.recipientHash,
          refundAddress: record.refundAddress,
          recipient: record.recipient,
          ephemeralPubKey: record.ephemeralPublicKey,
          stealthTag: record.stealthTag,
          sharedSecret: record.sharedSecret,
          nonce: record.nonce,
          // No paylink params — this is a direct ENS deposit
        }),
      })

      if (!response.ok) {
        const err = await response.text()
        throw new Error(`Relayer returned ${response.status}: ${err}`)
      }

      const result = (await response.json()) as { jobId: string }
      StealthAddressStore.updateStatus(record.depositAddress, "sweeping", result.jobId)
      console.log(
        `[SweepPoller] Sweep triggered for ${record.depositAddress}, jobId: ${result.jobId}`,
      )
    } catch (err) {
      console.error(`[SweepPoller] Failed to trigger sweep for ${record.depositAddress}:`, err)
      // Revert to pending so we retry on next tick
      StealthAddressStore.updateStatus(record.depositAddress, "pending")
    }
  }
}
