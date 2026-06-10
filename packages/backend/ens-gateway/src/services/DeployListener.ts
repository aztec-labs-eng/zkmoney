/**
 * DeployListener — WS-driven "sweep done" observer for stealth deposits.
 *
 * The chain is the dedup / done-bus for the decentralized sweeper fleet: a
 * sweep deploys a StealthDeposit at the deposit's CREATE2 address, and the
 * factory emits `StealthDepositDeployed(depositAddress, …)`. That event is the
 * universal "this deposit is bridged" signal — true no matter WHICH relayer
 * (ours, a peer, an external operator, or a third party) did the sweep. This
 * listener watches it and marks the matching row swept, so `/pending-sweeps`
 * stays unswept-only without the gateway having to phone any single relayer
 * for job status. See docs/proposals/decentralized-relayer.md §5.
 *
 * Structurally parallel to TransferListener (same WS subscription + backfill +
 * forward-only cursor + reconnect machinery) but:
 *   - watches `StealthDepositDeployed` on the factory, not `Transfer` on the token;
 *   - uses a SEPARATE cursor key (`<chainId>:deploy`) so the two streams advance
 *     independently and never clobber each other's `event_cursor` row;
 *   - marks swept rather than dispatching a sweep.
 *
 * `processLog` is idempotent: `markSwept` is a no-op (returns false) once the
 * row is already swept, so backfill replays after a restart cost nothing.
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

import type { IStealthAddressStore } from "../stores/IStealthAddressStore.js"
import type { IEventCursorStore } from "../stores/IEventCursorStore.js"
import type { GatewayConfig } from "../utils/config.js"

const STEALTH_DEPOSIT_DEPLOYED_EVENT = parseAbiItem(
  "event StealthDepositDeployed(address indexed depositAddress, bytes32 indexed recipientHash, address refundAddress, address token, address portal)",
)

// Cap on backfill window per eth_getLogs call (see TransferListener for the
// provider-cap rationale; the chunker walks the range in CHUNK_SIZE windows).
const BACKFILL_CHUNK_SIZE = 500n

// Reconnect backoff: 1s, 2s, 4s, … capped at 30s.
const RECONNECT_BASE_MS = 1_000
const RECONNECT_CAP_MS = 30_000

type DeployedLog = Log<bigint, number, false, typeof STEALTH_DEPOSIT_DEPLOYED_EVENT>

export class DeployListener {
  private rpcClient: PublicClient
  private wsClient: PublicClient | null = null
  private unwatch: (() => void) | null = null
  private running = false
  private reconnectAttempts = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  /** Cursor key, distinct from TransferListener's so the streams don't collide. */
  private cursorKey: string

  constructor(
    private readonly config: GatewayConfig,
    private readonly stealthStore: IStealthAddressStore,
    private readonly cursorStore: IEventCursorStore,
  ) {
    this.rpcClient = createPublicClient({ transport: http(config.l1RpcUrl) }) as PublicClient
    this.cursorKey = `${config.l1ChainId.toString()}:deploy`
  }

  async start(): Promise<void> {
    if (this.running) {
      console.warn("[DeployListener] Already running")
      return
    }
    this.running = true

    const head = await this.rpcClient.getBlockNumber()
    const cursor = await this.cursorStore.get(this.cursorKey)
    if (cursor === null) {
      await this.cursorStore.initialize(this.cursorKey, head)
      console.log(
        `[DeployListener] Initialised cursor at L1 head ${head} (key ${this.cursorKey})`,
      )
    } else if (cursor < head) {
      console.log(
        `[DeployListener] Backfilling StealthDepositDeployed (key ${this.cursorKey}): ${cursor + 1n} → ${head}`,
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
        console.warn("[DeployListener] Error during unwatch:", err)
      }
      this.unwatch = null
    }
    this.wsClient = null
    console.log("[DeployListener] Stopped")
  }

  // ── Backfill ─────────────────────────────────────────────────────────────

  private async backfill(fromBlock: bigint, toBlock: bigint): Promise<void> {
    let cursor = fromBlock
    while (cursor <= toBlock) {
      const windowEnd =
        cursor + BACKFILL_CHUNK_SIZE - 1n > toBlock ? toBlock : cursor + BACKFILL_CHUNK_SIZE - 1n
      try {
        const logs = (await this.rpcClient.getLogs({
          address: this.config.factoryAddress,
          event: STEALTH_DEPOSIT_DEPLOYED_EVENT,
          fromBlock: cursor,
          toBlock: windowEnd,
        })) as unknown as DeployedLog[]

        for (const log of logs) {
          // A failed handle leaves the cursor put so the event replays on the
          // next restart/reconnect — don't batch-advance past a failed log.
          if (!(await this.processLog(log))) return
        }

        await this.cursorStore.advance(this.cursorKey, windowEnd)
      } catch (err) {
        console.error(
          `[DeployListener] Backfill failed for ${cursor}..${windowEnd}; stopping backfill:`,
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

    // Probe before trusting the socket (see TransferListener): a live-but-wrong
    // -network ws endpoint fails silently. Cross-check chain ids; rejection
    // feeds the reconnect loop, which backfills each retry.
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
        console.error("[DeployListener] WS endpoint rejected:", err)
        this.scheduleReconnect()
        return
      }
    }

    const watchArgs = {
      address: this.config.factoryAddress,
      event: STEALTH_DEPOSIT_DEPLOYED_EVENT,
      onLogs: (logs: readonly DeployedLog[]) => {
        for (const log of logs) {
          this.processLog(log).catch((err) => {
            console.error("[DeployListener] processLog error:", err)
          })
        }
      },
      onError: (err: Error) => {
        console.warn("[DeployListener] Subscription error:", err)
        this.scheduleReconnect()
      },
    }

    // Fall back to HTTP polling when no WS URL is configured (local anvil /
    // unit tests). watchEvent's `poll: true` overload widens the params.
    this.unwatch = this.config.l1WsUrl
      ? this.wsClient.watchEvent(watchArgs)
      : this.wsClient.watchEvent({ ...watchArgs, poll: true })

    this.reconnectAttempts = 0
    console.log(
      `[DeployListener] Subscribed to StealthDepositDeployed (${this.config.l1WsUrl ? "ws" : "poll-fallback"})`,
    )
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer) return

    const delay = Math.min(
      RECONNECT_BASE_MS * Math.pow(2, this.reconnectAttempts),
      RECONNECT_CAP_MS,
    )
    this.reconnectAttempts += 1

    console.log(`[DeployListener] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`)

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
        const cursor = await this.cursorStore.get(this.cursorKey)
        if (cursor !== null && cursor < head) {
          await this.backfill(cursor + 1n, head)
        }
        await this.openSubscription()
      } catch (err) {
        console.error("[DeployListener] Reconnect failed:", err)
        this.scheduleReconnect()
      }
    }, delay)
  }

  // ── Per-event handler ────────────────────────────────────────────────────

  /**
   * Returns `true` when the cursor is safe to advance past this log (handled,
   * irrelevant, or unrecoverable), and `false` when a transient failure means
   * the event must be replayed — the caller must not advance past it.
   */
  private async processLog(log: DeployedLog): Promise<boolean> {
    const depositAddress = log.args?.depositAddress
    const blockNumber = log.blockNumber
    if (!depositAddress || blockNumber === undefined) {
      console.warn("[DeployListener] Malformed StealthDepositDeployed log, skipping:", log)
      return true
    }

    try {
      const transitioned = await this.stealthStore.markSwept(depositAddress as Address)
      if (transitioned) {
        console.log(
          `[DeployListener] ${depositAddress} marked swept (StealthDepositDeployed @ block ${blockNumber})`,
        )
      }
    } catch (err) {
      console.error(`[DeployListener] markSwept failed for ${depositAddress}:`, err)
      // Don't advance the cursor — replay on next reconnect / restart.
      return false
    }

    await this.cursorStore.advance(this.cursorKey, blockNumber)
    return true
  }
}
