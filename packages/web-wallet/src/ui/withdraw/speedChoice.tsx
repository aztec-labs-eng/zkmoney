/**
 * The row that shows the Standard/Faster choice every tipped burn offers, and the words for a
 * Faster the flow cannot afford. The choice and its outcome are wallet-features'
 * `flows/withdraw/useSpeedChoice`.
 */
import type {
  SpeedChoice,
  SpeedOutcome,
} from "@obsidion/wallet-features/flows/withdraw/useSpeedChoice"
import speedCopy from "@obsidion/wallet-features/withdraw/WithdrawalSpeedPicker.copy"
import { WithdrawalSpeedChecking, WithdrawalSpeedPicker } from "./WithdrawalSpeedPicker"

export const FASTER_BLOCKED_COPY = speedCopy.amountBlocked
/** Why Faster is refused where the tip rides on top of the amount. */
export const BALANCE_TIP_BLOCKED_COPY = speedCopy.balanceBlocked

/** The Speed row: checking while the first quote is out, then the choice; nothing without an offer. */
export function SpeedRow({
  choice,
  outcome,
  disabled,
  afterSeconds,
}: {
  choice: SpeedChoice
  outcome: SpeedOutcome
  disabled?: boolean
  /** Seconds the trip takes after the release, such as a bridge's leg. */
  afterSeconds?: number
}) {
  if (!choice.offer) return choice.loading ? <WithdrawalSpeedChecking /> : null
  return (
    <WithdrawalSpeedPicker
      value={choice.speed}
      onChange={choice.setSpeed}
      faster={choice.offer}
      settled={choice.settled}
      fasterBlocked={outcome.blocked}
      disabled={disabled}
      afterSeconds={afterSeconds}
    />
  )
}
