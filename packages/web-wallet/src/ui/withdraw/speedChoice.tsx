import type {
  SpeedChoice,
  SpeedOutcome,
} from "@obsidion/wallet-features/flows/withdraw/useSpeedChoice"
import { WithdrawalSpeedChecking, WithdrawalSpeedPicker } from "./WithdrawalSpeedPicker"

export const FASTER_BLOCKED_COPY = "The amount can't cover the tip"
export const BALANCE_TIP_BLOCKED_COPY = "Your balance can't cover the tip"

export function SpeedRow({
  choice,
  outcome,
  disabled,
  afterSeconds,
}: {
  choice: SpeedChoice
  outcome: SpeedOutcome
  disabled?: boolean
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
