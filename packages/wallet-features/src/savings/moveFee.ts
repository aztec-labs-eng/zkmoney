import { WalletError } from "@obsidion/core/errors"
import type { MoveDirection, SavingsPosition } from "@obsidion/front-core/headless"

/**
 * The fee a refused move's tips stand for, in dollars: the tips themselves on a move in, and on a
 * move out the shares they name at the position's `worth`. Unset when the refusal names no tips.
 */
export function refusedMoveFee(
  err: unknown,
  direction: MoveDirection,
  position: Pick<SavingsPosition, "shares"> | null,
  worth: bigint | undefined,
): bigint | undefined {
  const tips = tipsOf(err)
  return tips === undefined || direction === "in" || !position || worth === undefined
    ? tips
    : (tips * worth) / (position.shares || 1n)
}
