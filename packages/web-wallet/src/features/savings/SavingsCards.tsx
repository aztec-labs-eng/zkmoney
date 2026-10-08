import { useState } from "react"
import type { SavingsDirection } from "@obsidion/front-core"
import { Icon } from "@obsidion/web-ds"
import { apyPercent } from "./EarningsCalculator"
import { KeyFacts, RateHistory, SavingsDetailsSheet, YieldSources } from "./SavingsDetailsSheet"

const HOW_IT_WORKS = [
  "Funds are swapped to USDS and added to your private vault.",
  "USDS earns the Sky Savings Rate. Rewards accrue every block.",
  "No lock-up. You can transfer out of savings at any time.",
]

/** Under Home's card on the Savings account: what it earns on. */
export function SavingsCards({
  apy,
  value,
  onMove,
}: {
  apy: number | undefined
  /** The Savings value as shown, hidden or not. */
  value: string
  onMove: (direction: SavingsDirection, amount?: string) => void
}) {
  const [sheet, setSheet] = useState<"details" | null>(null)
  const [howOpen, setHowOpen] = useState(false)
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
            <b>{apy === undefined ? "Rate unavailable" : `${apyPercent(apy)} current APY`}</b>
            {apy !== undefined && <small>Rate is variable</small>}
            <small>{value} earning</small>
          </span>
        </div>
        <hr className="ww-divider" />
        <section className="ww-savings__how">
          <button
            type="button"
            className="zkm-btn-reset ww-savings__how-head"
            aria-expanded={howOpen}
            onClick={() => setHowOpen((o) => !o)}
          >
            How it works
            <Icon name={howOpen ? "chevron-up" : "chevron-down"} size={16} />
          </button>
          {howOpen && (
            <div className="ww-savings__how-body">
              <ul className="ww-savings__points">
                {HOW_IT_WORKS.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
              <h4>Key facts</h4>
              <KeyFacts />
              <h4>Rate history</h4>
              <RateHistory apy={apy} />
              <h4>Where the yield comes from (Sky, 2025)</h4>
              <YieldSources />
              <button
                type="button"
                className="zkm-btn-reset ww-savings__link"
                onClick={() => setSheet("details")}
              >
                Rate history, backing and risks <Icon name="chevron-right" size={10} />
              </button>
            </div>
          )}
        </section>
      </section>
      {sheet === "details" && (
        <SavingsDetailsSheet
          apy={apy}
          onAddFunds={() => onMove("in")}
          onClose={() => setSheet(null)}
        />
      )}
    </>
  )
}
