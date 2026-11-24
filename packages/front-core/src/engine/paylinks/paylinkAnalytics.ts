/**
 * What the wallet's analytics says about an amount and a payment link, without either: an amount as
 * a range, and a link as a hash only its holders can derive. A payment link's lifecycle events carry
 * these, through the platform's telemetry.
 */

import { amountBucket, type AmountRange } from "../page/amountBucket"

const PAYLINK_PH_DOMAIN = "zkm/paylink-analytics/v3\0"

export type PaylinkFlavor = "direct" | "email" | "zk"

const ROLLUP_ADDRESS_BYTES = 20
const SECRET_BYTES = 32

/**
 * Funnel join key, client stage. Creator and claimant both hold the link's secret (it rides the
 * bearer fragment and never appears on-chain), so both derive the same value — and only link
 * holders can. The secret already separates flavors, since flavor is an input to its derivation;
 * the rollup address is mixed in because the same secret could recur across networks. This stage
 * keeps the secret off the wire; the server's pepper breaks the stored pid back to this hash.
 */
export async function paylinkPh(input: {
  /** Active network's rollup address, `0x` + 40 hex. */
  rollupAddress: string
  /** The link's escrow secret, a 32-byte field. */
  secret: { toBuffer(): Uint8Array }
}): Promise<string> {
  const addr = input.rollupAddress.toLowerCase()
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (!/^0x[0-9a-f]{40}$/.test(addr)) throw new Error("malformed rollup address")
  const keyBytes = input.secret.toBuffer()
  if (keyBytes.length !== SECRET_BYTES) {
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error("paylink secret must be a 32-byte field")
  }
  const prefix = new TextEncoder().encode(PAYLINK_PH_DOMAIN)
  const bytes = new Uint8Array(prefix.length + ROLLUP_ADDRESS_BYTES + SECRET_BYTES)
  bytes.set(prefix)
  for (let i = 0; i < ROLLUP_ADDRESS_BYTES; i++) {
    bytes[prefix.length + i] = parseInt(addr.slice(2 + 2 * i, 4 + 2 * i), 16)
  }
  bytes.set(keyBytes, prefix.length + ROLLUP_ADDRESS_BYTES)
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")
}

/** A range, or `unknown` when this device could not read the amount — never a guessed range. */
export type PaylinkAmountBucket = AmountRange | "unknown"

export function paylinkAmountBucket(
  amount: bigint | undefined,
  decimals: number,
): PaylinkAmountBucket {
  return amount === undefined ? "unknown" : amountBucket(amount, decimals)
}

export interface PaylinkLifecycleEvent {
  // `link_opened` is the funnel top: any /link mount by a link holder, claimed or not. `claimed`
  // is the escrow spent on L2, into an account or to Ethereum; the L1 payout is not part of it.
  stage: "created" | "link_opened" | "claimed" | "refunded"
  flavor: PaylinkFlavor
  amount_bucket: PaylinkAmountBucket
  paylink_ph: string
}
