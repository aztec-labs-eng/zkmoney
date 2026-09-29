import { usdBalance } from "../../ui/format"
import { APY_LABEL, daysToEarn, simpleEarnings, usdCompact } from "./earnMath"

/** What the calculator's start amount would pay, shown until the first deposit. */
export function EarnPreviewCard({ amount }: { amount: number }) {
  const per = simpleEarnings(amount)
  const days = daysToEarn(amount)
  const tiles = [
    { label: "Every day", value: per.day, note: "pays out while you sleep" },
    { label: "Every month", value: per.month, note: "about a coffee" },
    { label: "Every year", value: per.year, note: "before compounding" },
  ]
  return (
    <section className="ww-earn-card ww-earn-preview" aria-label="Earnings preview">
      <div className="ww-earn-preview__head">
        What {usdCompact(amount)} earns at {APY_LABEL}
        <span>Preview · uses your calculator amount</span>
      </div>
      <div className="ww-earn-tiles">
        {tiles.map((tile) => (
          <div className="ww-earn-tile" key={tile.label}>
            {tile.label}
            <b>{usdBalance(String(tile.value))}</b>
            {tile.note}
          </div>
        ))}
      </div>
      <div className="ww-earn-milestone">
        <div className="ww-earn-milestone__row">
          <span>
            Next milestone
            <b>First $1.00 in rewards</b>
          </span>
          <em>
            {Number.isFinite(days)
              ? `${days} ${days === 1 ? "day" : "days"} after you add ${usdCompact(amount)}`
              : "Add funds to start"}
          </em>
        </div>
        <div className="ww-earn-milestone__bar">
          <i style={{ width: "4px" }} />
        </div>
      </div>
      <div className="ww-earn-preview__divider" />
      <div className="ww-earn-preview__history">
        History
        <span>No transactions yet</span>
      </div>
    </section>
  )
}
