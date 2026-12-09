import type { TicketSignupStash } from "@obsidion/front-core/headless"

/** A link with no ticket for this signup, which pays the name's own deposit when it covers it. */
export interface LinkDeposit {
  fragment: string
  /** The note, base units. */
  amount: bigint
  /** The prover tip the split committed, base units, and the speed with it. */
  proverTip: bigint
  speed?: "standard" | "faster"
  /** The withdrawal fee the split was priced with, base units. */
  withdrawalFee?: string
  /** The link creator's verified tag. */
  senderTag?: string
  /** The past-user check handed the link out. */
  pastUser?: true
}

/** A `paid` marker's link, with the tip its split committed: it pays the deposit it covers. */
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
