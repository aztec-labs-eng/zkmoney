export type LinkStatus = "unclaimed" | "claimed" | "expired" | "retired" | "unrecognized"

export type CreateStage = "building" | "proving" | "submitting"

export type LinkFlavor = "direct" | "email"

export interface PaymentLink {
  url: string
  fragment: string
  amount?: string
  baseUnits?: bigint
  tokenAddress?: string
  status: LinkStatus
  flavor: LinkFlavor
  claimableFrom?: number
  claimableUntil?: number
  txHash?: string
  memo?: string
  senderTag?: string
}
