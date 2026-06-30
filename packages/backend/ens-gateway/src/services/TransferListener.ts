// FROZEN — Obsidion deposit (L1→L2 stealth-bridge) role. Part of the
// Obsidion-side deposit infrastructure, frozen for the live-deployment
// integration: the deposit path is subsumed by oxide-native relayer/SIPA infra
// and rewires in a follow-up, so it is intentionally NOT extended or
// dev-configured here — no behavior change (DESIGN.md §2.4). ens-gateway's L2
// tag / XMTP / App-Attest roles are unaffected and remain live.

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
 *   - Only a `pending` record dispatches `POST /sweep`; `sweeping` records are
 *     left to the SweepPoller reconcile loop, and `swept`/`failed` are no-ops.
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
          // A failed dispatch leaves the cursor where it is so the event
          // replays on the next restart/reconnect. Stop here rather than
          // batch-advancing to windowEnd, which would skip the failed log.
          if (!(await this.processLog(log))) return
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

    // Probe before trusting the socket: a live-but-wrong-network ws
    // endpoint fails silently (backfill still works over HTTP). Cross-check
    // chain ids against the HTTP endpoint; rejection feeds the reconnect
    // loop, which backfills each retry — degraded polling, not silence.
    if (this.config.l1WsUrl) {
      try {
        const [wsChain, httpChain] = await Promise.all([
          this.wsClient.getChainId(),
          this.rpcClient.getChainId(),
        ])
        if (wsChain !== httpChain) {
          throw new Error(`ws endpoint is chain ${wsChain}, http endpoint is chain ${httpChain}`)
        }
      } catch (err) {
        console.error("[TransferListener] WS endpoint rejected:", err)
        this.scheduleReconnect()
        return
      }
    }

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

  /**
   * Returns `true` when the cursor is safe to advance past this log (handled,
   * irrelevant, or unrecoverable), and `false` when a transient failure means
   * the event must be replayed on the next restart/reconnect — the caller must
   * not advance the cursor past it.
   */
  private async processLog(log: TransferLog): Promise<boolean> {
    const to = log.args?.to
    const from = log.args?.from
    const value = log.args?.value
    const blockNumber = log.blockNumber
    if (!to || !from || value === undefined || blockNumber === undefined) {
      console.warn("[TransferListener] Malformed Transfer log, skipping:", log)
      return true
    }

    const record = await this.stealthStore.getAddress(to as Address)
    if (!record) {
      // Not a tracked address — advance cursor and move on.
      await this.cursorStore.advance(this.chainKey, blockNumber)
      return true
    }

    // Only a `pending` address triggers a sweep. `sweeping` is owned by the
    // SweepPoller reconcile loop; `swept`/`failed` are terminal here. A repeat
    // deposit to an already-swept address can't be auto-resweept against the
    // alpha relayer (no `/resweep` endpoint) — surface a warning so it can be
    // handled manually.
    if (record.status !== "pending") {
      if (record.status === "swept") {
        console.warn(
          `[TransferListener] Repeat Transfer to already-swept ${record.depositAddress}; manual resweep required`,
        )
      }
      await this.cursorStore.advance(this.chainKey, blockNumber)
      return true
    }

    try {
      await this.captureFunding(record, log, from as Address, value)
      await this.triggerSweep(record)
    } catch (err) {
      console.error(`[TransferListener] handleTransfer failed for ${record.depositAddress}:`, err)
      // Don't advance the cursor — replay on next reconnect / restart.
      return false
    }

    await this.cursorStore.advance(this.chainKey, blockNumber)
    return true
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

  // ── Relayer dispatch ─────────────────────────────────────────────────────

  private async triggerSweep(record: StealthAddressRecord): Promise<void> {
    await this.stealthStore.updateStatus(record.depositAddress, "sweeping")

    const response = await fetch(`${this.config.relayerUrl}/sweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(this.config.relayerHeaders ?? {}) },
      body: JSON.stringify({
        depositAddress: record.depositAddress,
        salt: record.salt,
        recipientHash: record.recipientHash,
        refundAddress: record.refundAddress,
        recipient: record.recipient,
        ephemeralPubKey: record.ephemeralPublicKey,
        sharedSecret: record.sharedSecret,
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
}
