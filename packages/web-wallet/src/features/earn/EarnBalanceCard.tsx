import { GradientToggle, PrimaryGradientButton } from "@obsidion/web-ds"
import { usdBalance } from "../../ui/format"
import { APY_LABEL, splitTicking } from "./earnMath"
import type { EarnView } from "./useEarn"

export function EarnBalanceCard({
  earn,
  onAdd,
  onWithdraw,
}: {
  earn: EarnView
  onAdd: () => void
  onWithdraw: () => void
}) {
  const funded = earn.earnBalance > 0
  const { whole, ticking } = splitTicking(earn.earnBalance)
  const rewards = Math.round(earn.totalRewards * 100) / 100
  return (
    <section className="ww-earn-card ww-earn-hero" aria-label="Earn balance">
      <div className="ww-earn-hero__head">
        <span>Earn balance</span>
        <span className="ww-earn-apy">{APY_LABEL}</span>
      </div>
      <div className="ww-earn-hero__stats">
        <span
          className="ww-earn-hero__amount"
          data-funded={funded || undefined}
          data-testid="earn-balance"
        >
          {whole}
          {funded && <small aria-hidden>{ticking}</small>}
        </span>
        <span className="ww-earn-hero__rewards">
          <span>
            Total rewards
            <i
              title="Rewards booked to your history plus what has accrued since."
              aria-label="About total rewards"
            >
              ⓘ
            </i>
          </span>
          <b data-positive={rewards > 0 || undefined}>{usdBalance(String(rewards))}</b>
        </span>
      </div>
      <div className="ww-earn-hero__actions">
        <div className="ww-earn-home-row">
          <span>
            Home balance · <b>{usdBalance(String(earn.homeBalance))}</b>
          </span>
          <label>
            Include cents
            <GradientToggle isOn={earn.state.includeCents} onChange={earn.toggleIncludeCents} />
          </label>
        </div>
        <div className="ww-earn-hero__buttons">
          <PrimaryGradientButton title="Add funds" onClick={onAdd} />
          <button
            type="button"
            className="zkm-btn-reset ww-earn-btn-secondary"
            disabled={!funded}
            onClick={onWithdraw}
          >
            Withdraw
          </button>
        </div>
      </div>
    </section>
  )
}
