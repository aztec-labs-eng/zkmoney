/**
 * TransferListener — WS-driven funding detector for stealth deposits.
 *
 * Replaces the `balanceOf` polling loop in `SweepPoller` with a single
 * long-lived WebSocket subscription to the bridge token's `Transfer` events.
 * A persistent forward-only block cursor (`event_cursor`) handles backfill
 * across restarts and WS disconnects.
 *
 * Lifecycle on start():
 *   1. Read `last_seen_block` from `event_cursor`. If absent, initialise to
 *      the current L1 head (no retrospective scan on a fresh deployment).
 *   2. Run an `eth_getLogs` backfill from `last_seen_block + 1` → `latest`,
 *      replaying each Transfer through `handleTransfer`. Advance the cursor
 *      after each event.
 *   3. Open a WS subscription to `Transfer(_, to, _)` and route every event
 *      through the same handler.
 *   4. On WS disconnect, reconnect with exponential backoff; the cursor
 *      closes the gap on resume.
 *
 * `handleTransfer` is idempotent:
 *   - `setFundingDetails` is first-write-wins (SQL gate on `funding_tx_hash IS NULL`).
 *   - `updateStatus('sweeping')` is a no-op when the record is already sweeping.
 *   - Repeat transfers while a job is active set `resweep_requested` so the
 *     reconciler runs one follow-up resweep after the active job completes.
 *   - For already-deployed deposit contracts, the listener routes to the
 *     relayer's `POST /resweep` (Unit 6) instead of `POST /sweep`.
 */

import {
  createPublicClient,
  http,
  webSocket,
  parseAbiItem,
  type Address,
  type PublicClient,
  type Log,
} from "viem"

import type { IStealthAddressStore, StealthAddressRecord } from "../stores/IStealthAddressStore.js"
import type { IEventCursorStore } from "../stores/IEventCursorStore.js"
import type { GatewayConfig } from "../utils/config.js"

const TRANSFER_EVENT = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
)

// Cap on backfill window per eth_getLogs call. Some providers (Alchemy free
// tier, Infura) cap getLogs at 10 blocks; the chunker walks the range in
// CHUNK_SIZE-block windows so cold restarts on those providers don't fail.
const BACKFILL_CHUNK_SIZE = 500n

// Reconnect backoff: 1s, 2s, 4s, … capped at 30s.
const RECONNECT_BASE_MS = 1_000
const RECONNECT_CAP_MS = 30_000

type TransferLog = Log<bigint, number, false, typeof TRANSFER_EVENT>

export class TransferListener {
  private rpcClient: PublicClient
  private wsClient: PublicClient | null = null
  private unwatch: (() => void) | null = null
  private running = false
  private reconnectAttempts = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private chainKey: string

  constructor(
    private readonly config: GatewayConfig,
    private readonly stealthStore: IStealthAddressStore,
    private readonly cursorStore: IEventCursorStore,
  ) {
    this.rpcClient = createPublicClient({ transport: http(config.l1RpcUrl) }) as PublicClient
    this.chainKey = config.l1ChainId.toString()
  }

  async start(): Promise<void> {
    if (this.running) {
      console.warn("[TransferListener] Already running")
      return
    }
    this.running = true

    const head = await this.rpcClient.getBlockNumber()
    const cursor = await this.cursorStore.get(this.chainKey)
    if (cursor === null) {
      await this.cursorStore.initialize(this.chainKey, head)
      console.log(
        `[TransferListener] Initialised cursor at L1 head ${head} (chain ${this.chainKey})`,
      )
    } else if (cursor < head) {
      console.log(
        `[TransferListener] Backfilling Transfer events (chain ${this.chainKey}): ${cursor + 1n} → ${head}`,
      )
      await this.backfill(cursor + 1n, head)
    }

    await this.openSubscription()
  }

  stop(): void {
    this.running = false
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.unwatch) {
      try {
        this.unwatch()
      } catch (err) {
        console.warn("[TransferListener] Error during unwatch:", err)
      }
      this.unwatch = null
    }
    this.wsClient = null
    console.log("[TransferListener] Stopped")
  }

  // ── Backfill ─────────────────────────────────────────────────────────────

  private async backfill(fromBlock: bigint, toBlock: bigint): Promise<void> {
    let cursor = fromBlock
    while (cursor <= toBlock) {
      const windowEnd =
        cursor + BACKFILL_CHUNK_SIZE - 1n > toBlock ? toBlock : cursor + BACKFILL_CHUNK_SIZE - 1n
      try {
        const logs = (await this.rpcClient.getLogs({
          address: this.config.tokenAddress,
          event: TRANSFER_EVENT,
          fromBlock: cursor,
          toBlock: windowEnd,
        })) as unknown as TransferLog[]

        for (const log of logs) {
          await this.processLog(log)
        }

        await this.cursorStore.advance(this.chainKey, windowEnd)
      } catch (err) {
        console.error(
          `[TransferListener] Backfill failed for ${cursor}..${windowEnd}; stopping backfill:`,
          err,
        )
        return
      }
      cursor = windowEnd + 1n
    }
  }

  // ── Subscription ─────────────────────────────────────────────────────────

  private async openSubscription(): Promise<void> {
    if (!this.running) return

    const transport = this.config.l1WsUrl
      ? webSocket(this.config.l1WsUrl)
      : http(this.config.l1RpcUrl)

    this.wsClient = createPublicClient({ transport }) as PublicClient

    const watchArgs = {
      address: this.config.tokenAddress,
      event: TRANSFER_EVENT,
      onLogs: (logs: readonly TransferLog[]) => {
        for (const log of logs) {
          this.processLog(log).catch((err) => {
            console.error("[TransferListener] processLog error:", err)
          })
        }
      },
      onError: (err: Error) => {
        console.warn("[TransferListener] Subscription error:", err)
        this.scheduleReconnect()
      },
    }

    // Fall back to HTTP polling when no WS URL is configured (local anvil /
    // unit tests). watchEvent's `poll: true` overload widens the params, so
    // we branch the call.
    this.unwatch = this.config.l1WsUrl
      ? this.wsClient.watchEvent(watchArgs)
      : this.wsClient.watchEvent({ ...watchArgs, poll: true })

    this.reconnectAttempts = 0
    console.log(
      `[TransferListener] Subscribed to Transfer (${this.config.l1WsUrl ? "ws" : "poll-fallback"})`,
    )
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer) return

    const delay = Math.min(
      RECONNECT_BASE_MS * Math.pow(2, this.reconnectAttempts),
      RECONNECT_CAP_MS,
    )
    this.reconnectAttempts += 1

    console.log(`[TransferListener] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`)

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null
      if (this.unwatch) {
        try {
          this.unwatch()
        } catch {
          // ignore
        }
        this.unwatch = null
      }
      this.wsClient = null

      // Backfill the gap before re-subscribing.
      try {
        const head = await this.rpcClient.getBlockNumber()
        const cursor = await this.cursorStore.get(this.chainKey)
        if (cursor !== null && cursor < head) {
          await this.backfill(cursor + 1n, head)
        }
        await this.openSubscription()
      } catch (err) {
        console.error("[TransferListener] Reconnect failed:", err)
        this.scheduleReconnect()
      }
    }, delay)
  }

  // ── Per-event handler ────────────────────────────────────────────────────

  private async processLog(log: TransferLog): Promise<void> {
    const to = log.args?.to
    const from = log.args?.from
    const value = log.args?.value
    const blockNumber = log.blockNumber
    if (!to || !from || value === undefined || blockNumber === undefined) {
      console.warn("[TransferListener] Malformed Transfer log, skipping:", log)
      return
    }

    const record = await this.stealthStore.getAddress(to as Address)
    if (!record) {
      // Not a tracked address — advance cursor and move on.
      await this.cursorStore.advance(this.chainKey, blockNumber)
      return
    }

    if (record.status === "failed") {
      await this.cursorStore.advance(this.chainKey, blockNumber)
      return
    }

    try {
      await this.captureFunding(record, log, from as Address, value)

      if (record.status === "sweeping" || (record.status === "resweep_pending" && record.sweepJobId)) {
        await this.stealthStore.markResweepRequested(record.depositAddress)
        console.log(
          `[TransferListener] Queued follow-up resweep for ${record.depositAddress} while job ${record.sweepJobId ?? "(pending)"} is active`,
        )
        await this.cursorStore.advance(this.chainKey, blockNumber)
        return
      }

      if (record.status === "swept" || record.status === "resweep_pending") {
        await this.triggerResweep(record)
        await this.cursorStore.advance(this.chainKey, blockNumber)
        return
      }

      const deployed = await this.isDeployed(record.depositAddress)
      if (deployed) {
        await this.triggerResweep(record)
      } else {
        await this.triggerSweep(record)
      }
    } catch (err) {
      console.error(
        `[TransferListener] handleTransfer failed for ${record.depositAddress}:`,
        err,
      )
      // Don't advance the cursor — replay on next reconnect / restart.
      return
    }

    await this.cursorStore.advance(this.chainKey, blockNumber)
  }

  private async captureFunding(
    record: StealthAddressRecord,
    log: TransferLog,
    from: Address,
    value: bigint,
  ): Promise<void> {
    if (record.fundingTxHash) return
    if (!log.transactionHash) return
    await this.stealthStore.setFundingDetails(record.depositAddress, {
      fundingTxHash: log.transactionHash,
      fundingFromAddress: from,
      fundingAmount: value.toString(),
    })
    console.log(
      `[TransferListener] Captured funding for ${record.depositAddress}: tx=${log.transactionHash} from=${from} value=${value}`,
    )
  }

  private async isDeployed(address: Address): Promise<boolean> {
    const code = await this.rpcClient.getCode({ address })
    return !!code && code !== "0x"
  }

  // ── Relayer dispatch ─────────────────────────────────────────────────────

  private async triggerSweep(record: StealthAddressRecord): Promise<void> {
    await this.stealthStore.updateStatus(record.depositAddress, "sweeping")

    const response = await fetch(`${this.config.relayerUrl}/sweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        depositAddress: record.depositAddress,
        salt: record.salt,
        recipientHash: record.recipientHash,
        recoveryAddress: record.recoveryAddress,
        recipient: record.recipient,
        ephemeralPubKey: record.ephemeralPublicKey,
        blindingSalt: record.blindingSalt,
      }),
    })

    if (!response.ok) {
      const err = await response.text()
      await this.stealthStore.updateStatus(record.depositAddress, "pending")
      throw new Error(`/sweep returned ${response.status}: ${err}`)
    }

    const result = (await response.json()) as { jobId: string }
    await this.stealthStore.updateStatus(record.depositAddress, "sweeping", result.jobId)
    console.log(
      `[TransferListener] Sweep dispatched for ${record.depositAddress}, jobId: ${result.jobId}`,
    )
  }

  private async triggerResweep(record: StealthAddressRecord): Promise<void> {
    await this.stealthStore.updateStatus(record.depositAddress, "resweep_pending")

    const response = await fetch(`${this.config.relayerUrl}/resweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        depositAddress: record.depositAddress,
        recipient: record.recipient,
        recipientHash: record.recipientHash,
        blindingSalt: record.blindingSalt,
      }),
    })

    if (!response.ok) {
      const err = await response.text()
      await this.stealthStore.updateStatus(record.depositAddress, "resweep_pending")
      throw new Error(`/resweep returned ${response.status}: ${err}`)
    }

    const result = (await response.json()) as { jobId: string }
    await this.stealthStore.updateStatus(record.depositAddress, "resweep_pending", result.jobId)
    console.log(
      `[TransferListener] Resweep dispatched for ${record.depositAddress}, jobId: ${result.jobId}`,
    )
  }
}
