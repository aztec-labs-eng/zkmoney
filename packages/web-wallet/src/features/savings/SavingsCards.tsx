import { useState } from "react"
import type { SavingsDirection } from "@obsidion/front-core"
import { Icon } from "@obsidion/web-ds"
import { ChooseEarnSheet, COMING_EARN_OPTIONS } from "./ChooseEarnSheet"
import { EarningsCalculator, apyPercent } from "./EarningsCalculator"
import { SavingsDetailsSheet } from "./SavingsDetailsSheet"

const HOW_IT_WORKS = [
  "Funds you move here are swapped to USDS and stay in your own private account.",
  "USDS earns the Sky Savings Rate. Rewards accrue every block and are credited daily.",
  "No lock-up. Move back to Main or withdraw at any time.",
]

/** Under Home's card on the Savings account: what it earns on, the calculator, the other options. */
export function SavingsCards({
  apy,
  value,
  onMove,
  onCalculator,
}: {
  apy: number | undefined
  /** The Savings value as shown, hidden or not. */
  value: string
  onMove: (direction: SavingsDirection, amount?: string) => void
  onCalculator: () => void
}) {
  const [sheet, setSheet] = useState<"details" | "choose" | null>(null)
  const apyLabel = apy === undefined ? undefined : `${apyPercent(apy)} APY`
  return (
    <>
      <section className="ww-savings__card">
        <h3>You're earning on</h3>
        <div className="ww-savings__token">
          <span className="ww-savings__glyph" aria-hidden>
            $
          </span>
          <span>
            <b>USDS · Sky Savings Rate</b>
            <small>Dollar stablecoin issued by Sky</small>
          </span>
          <span className="ww-savings__token-rate">
            <b>{apyLabel ?? "Rate unavailable"}</b>
            <small>{value} earning</small>
          </span>
        </div>
        <hr className="ww-divider" />
        <h4>How it works</h4>
        <ul className="ww-savings__points">
          {HOW_IT_WORKS.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
        <button
          type="button"
          className="zkm-btn-reset ww-savings__link"
          onClick={() => setSheet("details")}
        >
          Rate history, backing and risks <Icon name="chevron-right" size={10} />
        </button>
      </section>
      <section className="ww-savings__card">
        <h3>
          Earnings calculator
          <button type="button" className="zkm-btn-reset ww-savings__link" onClick={onCalculator}>
            Year by year <Icon name="chevron-right" size={10} />
          </button>
        </h3>
        <EarningsCalculator apy={apy} onMove={(amount) => onMove("in", String(amount))} />
      </section>
      <section className="ww-savings__card">
        <h3>
          Other ways to earn
          <button
            type="button"
            className="zkm-btn-reset ww-savings__link"
            onClick={() => setSheet("choose")}
          >
            Compare all <Icon name="chevron-right" size={10} />
          </button>
        </h3>
        {COMING_EARN_OPTIONS.map((option) => (
          <div className="ww-savings__other" key={option.id}>
            <span className="ww-savings__glyph ww-savings__glyph--small" aria-hidden>
              {option.glyph}
            </span>
            <b>{option.name}</b>
            <em>{option.rate}</em>
            <button
              type="button"
              className="zkm-btn-reset ww-pill ww-pill--muted"
              onClick={() => setSheet("choose")}
            >
              Soon · Notify me
            </button>
          </div>
        ))}
      </section>
      {sheet === "details" && (
        <SavingsDetailsSheet
          apy={apy}
          onAddFunds={() => onMove("in")}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "choose" && (
        <ChooseEarnSheet apy={apy} earning={value} onClose={() => setSheet(null)} />
      )}
    </>
  )
}
