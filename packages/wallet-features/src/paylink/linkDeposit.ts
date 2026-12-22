import type { TicketSignupStash } from "@obsidion/front-core/headless"

export interface LinkDeposit {
  fragment: string
  amount: bigint
  proverTip: bigint
  speed?: "standard" | "faster"
  withdrawalFee?: string
  senderTag?: string
  pastUser?: true
}

export function linkDeposit(marker: TicketSignupStash | null): LinkDeposit | undefined {
  if (!marker?.paid || marker.amount === undefined) return undefined
  return {
    fragment: marker.fragment,
    amount: BigInt(marker.amount),
    proverTip: BigInt(marker.proverTip ?? 0),
    ...(marker.speed ? { speed: marker.speed } : {}),
    ...(marker.withdrawalFee !== undefined ? { withdrawalFee: marker.withdrawalFee } : {}),
    ...(marker.senderTag ? { senderTag: marker.senderTag } : {}),
    ...(marker.pastUser ? { pastUser: true as const } : {}),
  }
}
