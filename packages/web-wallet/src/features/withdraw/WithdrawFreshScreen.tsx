import { GradientText } from "@obsidion/web-ds"

/** Fresh-address withdrawal: paste a fresh L1 address, then fund it and add gas in two burns. */
export function WithdrawFreshScreen() {
  return (
    <div className="ww-panel ww-deposit ww-withdraw">
      <div className="ww-deposit__stealth">
        <GradientText size={24} weight={700}>
          Withdraw
        </GradientText>
        <p>Fresh address withdrawal</p>
      </div>
    </div>
  )
}
