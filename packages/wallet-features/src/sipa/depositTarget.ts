import type { Address } from "viem"

export interface DepositAddress {
  address: Address
  name: string
  publish?: () => Promise<void>
  source?: "pool" | "filling" | "derived"
}

export type ShownAddress = DepositAddress & {
  publishing?: boolean
  withheld?: boolean
  paused?: boolean
  sending?: boolean
}

export interface DepositTarget {
  kind: "registration"
  address: ShownAddress
  fee?: bigint
  floor?: bigint
  ask?: bigint
  held?: bigint
}

export const settledInCoin = (
  settled: bigint,
  decimals: { coin: number; settlement: number },
): bigint => (settled * 10n ** BigInt(decimals.coin)) / 10n ** BigInt(decimals.settlement)
