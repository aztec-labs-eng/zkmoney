import type { FundState } from "../flows/deposit/fundFromWalletTransition"
import type { L1TokenBalance } from "@obsidion/front-core/headless"

export const selectFeeChanged = (s: FundState, fee: string | undefined): boolean =>
  s.phase !== "form" &&
  (s.review.changed || (fee != null && s.review.fee !== undefined && fee !== s.review.fee))

export const selectShortfall = (s: FundState, read: L1TokenBalance | undefined) =>
  s.shortfall && s.shortfall.over === read ? s.shortfall.balance : undefined
