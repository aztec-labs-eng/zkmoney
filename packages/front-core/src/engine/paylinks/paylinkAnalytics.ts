import { WalletError } from "../errors"
import { amountBucket, type AmountRange } from "../page/amountBucket"

const PAYLINK_PH_DOMAIN = "zkm/paylink-analytics/v3\0"

export type PaylinkFlavor = "direct" | "email" | "zk"

const ROLLUP_ADDRESS_BYTES = 20
const SECRET_BYTES = 32

export async function paylinkPh(input: {
  rollupAddress: string
  secret: { toBuffer(): Uint8Array }
}): Promise<string> {
  const addr = input.rollupAddress.toLowerCase()
  if (!/^0x[0-9a-f]{40}$/.test(addr)) throw new WalletError("invariant", "malformed rollup address")
  const keyBytes = input.secret.toBuffer()
  if (keyBytes.length !== SECRET_BYTES)
    throw new WalletError("invariant", "paylink secret must be a 32-byte field")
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

export type PaylinkAmountBucket = AmountRange | "unknown"

export function paylinkAmountBucket(
  amount: bigint | undefined,
  decimals: number,
): PaylinkAmountBucket {
  return amount === undefined ? "unknown" : amountBucket(amount, decimals)
}

export interface PaylinkLifecycleEvent {
  stage: "created" | "link_opened" | "claimed" | "refunded"
  flavor: PaylinkFlavor
  amount_bucket: PaylinkAmountBucket
  paylink_ph: string
}
