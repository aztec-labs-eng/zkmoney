/**
 * Client for the gateway's public unswept-address feed (GET /pending-sweeps).
 *
 * Mirrors `ens-gateway`'s `PendingSweepIntent` shape. Carries only the public
 * sweep params — never `(recipient, sharedSecret)` — which is exactly what lets
 * a sweeper be privacy-blind (decentralized-relayer.md §1, §6).
 */

import type { Address, Hex } from "viem"

export interface PendingSweepIntent {
  /** Resolver that minted the intent (forward-compat; one resolver today). */
  resolver: Address
  /** CREATE2 deposit address to watch for funding and sweep. */
  depositAddress: Address
  /** CREATE2 salt. */
  salt: Hex
  /** Recipient hash passed to factory.deploy / the L1→L2 message. */
  recipientHash: Hex
  /** Protocol-owned refund address. */
  refundAddress: Address
  /** Resolver signature over the intent (forward-compat; empty today). */
  signature: string
}

/**
 * Pull the current set of unswept intents from a gateway. Throws on non-2xx so
 * the caller's tick can log-and-retry on the next poll.
 */
export async function fetchPendingSweeps(
  gatewayUrl: string,
  headers?: Record<string, string>,
): Promise<PendingSweepIntent[]> {
  const url = `${gatewayUrl.replace(/\/$/, "")}/pending-sweeps`
  const res = await fetch(url, { headers: { ...(headers ?? {}) } })
  if (!res.ok) {
    throw new Error(`GET /pending-sweeps returned ${res.status}: ${await res.text()}`)
  }
  const body = (await res.json()) as { intents?: PendingSweepIntent[] }
  return body.intents ?? []
}
