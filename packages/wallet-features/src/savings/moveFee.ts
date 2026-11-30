import { WalletError } from "@obsidion/core/errors"
import type { SavingsDirection, SavingsPosition } from "@obsidion/front-core/headless"

/** The tips a quote refused for exceeding the burn, in the burn's units. */
export const tipsOf = (err: unknown): bigint | undefined =>
  err instanceof WalletError && err.code === "move.tipsExceedAmount" && err.data?.tips
    ? BigInt(err.data.tips)
    : undefined

/**
 * The fee a refused move's tips stand for, in dollars: the tips themselves on a move in, and on a
 * move out the shares they name at the position's `worth`. Unset when the refusal names no tips.
 */
export function refusedMoveFee(
  err: unknown,
  direction: SavingsDirection,
  position: Pick<SavingsPosition, "shares"> | null,
  worth: bigint | undefined,
): bigint | undefined {
  const tips = tipsOf(err)
  return tips === undefined || direction === "in" || !position || worth === undefined
    ? tips
    : (tips * worth) / (position.shares || 1n)
}
