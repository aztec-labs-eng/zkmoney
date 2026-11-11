import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  assetUsd,
  holdingUsd,
  moveLimit,
  type HoldingPrice,
  type MoveLimit,
  type MoveLimits,
  type MoveQuote,
  type SavingsDirection,
} from "@obsidion/front-core"

const CENT = 10n ** BigInt(DEFAULT_DECIMALS - 2)

/** The limit of its vault a priced move does not fit. */
export interface VaultLimit {
  reason: MoveLimit
  /** What the vault takes now, in dollars; absent under a cent. */
  room?: bigint
}

/**
 * The limit a priced move does not fit, by the rule a burned move is delayed on. Unread `limits`
 * refuse nothing: the move's delayed state covers a vault that filled unseen.
 */
export function selectVaultLimit(
  direction: SavingsDirection,
  move: { amount: bigint; quote: MoveQuote } | undefined,
  limits: MoveLimits | undefined,
  price: HoldingPrice | undefined,
): VaultLimit | undefined {
  const reason = move && moveLimit({ direction, ...move }, limits)
  if (!reason || !limits) return undefined
  const room =
    price &&
    (direction === "in" ? assetUsd(limits.maxDeposit, price) : holdingUsd(limits.maxRedeem, price))
  return room !== undefined && room >= CENT ? { reason, room } : { reason }
}
