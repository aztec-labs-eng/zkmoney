/**
 * Event-driven funding detection — a per-relayer subscription to the bridge
 * token's `Transfer` events. Calls `onFunded(to)` for every transfer; the
 * Sweeper filters `to` against its watch set and runs the rendezvous decision.
 *
 * This is the low-latency trigger (primary sweeps the instant funding lands).
 * The Sweeper's periodic feed-refresh tick remains the correctness safety net
 * (catches funding that arrived before an intent was ingested, and any events
 * missed during a disconnect), so this watcher stays deliberately simple.
 *
 * Defaults to HTTP block-polling (robust, reconnect-free). Set `l1WsUrl` for a
 * lower-latency WebSocket subscription; on a ws error it logs and re-subscribes.
 */

import {
  createPublicClient,
  http,
  webSocket,
  parseAbiItem,
  type Address,
  type PublicClient,
} from "viem"
import type { Logger } from "@aztec/foundation/log"

const TRANSFER_EVENT = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
)

export type Unsubscribe = () => void

export interface FundingWatcherConfig {
  l1RpcUrl: string
  l1WsUrl?: string
  tokenAddress: Address
  logger: Logger
}

/** Subscribe to bridge-token Transfer events; invoke `onFunded(to)` per event. */
export function watchFunding(cfg: FundingWatcherConfig, onFunded: (to: Address) => void): Unsubscribe {
  let unwatch: (() => void) | null = null
  let stopped = false

  const subscribe = () => {
    if (stopped) return
    const transport = cfg.l1WsUrl ? webSocket(cfg.l1WsUrl) : http(cfg.l1RpcUrl)
    const client = createPublicClient({ transport }) as PublicClient

    const base = {
      address: cfg.tokenAddress,
      event: TRANSFER_EVENT,
      onLogs: (logs: readonly { args?: { to?: Address } }[]) => {
        for (const log of logs) {
          const to = log.args?.to
          if (to) onFunded(to)
        }
      },
      onError: (err: Error) => {
        cfg.logger.warn(`[funding] subscription error: ${err.message}`)
        // HTTP poll mode self-heals; only ws needs an explicit re-subscribe.
        if (cfg.l1WsUrl && !stopped) {
          try {
            unwatch?.()
          } catch {
            // ignore
          }
          unwatch = null
          setTimeout(subscribe, 2000)
        }
      },
    }

    unwatch = cfg.l1WsUrl
      ? client.watchEvent(base as never)
      : client.watchEvent({ ...base, poll: true } as never)

    cfg.logger.info(
      `[funding] watching Transfer on ${cfg.tokenAddress} (${cfg.l1WsUrl ? "ws" : "poll"})`,
    )
  }

  subscribe()

  return () => {
    stopped = true
    try {
      unwatch?.()
    } catch {
      // ignore
    }
    unwatch = null
  }
}
