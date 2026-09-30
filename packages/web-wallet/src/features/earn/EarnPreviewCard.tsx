import { apyLabel, daysToEarn, simpleEarnings } from "@obsidion/front-core"
import { usdBalance } from "../../ui/format"
import { usdCompactAtomic } from "./earnFormat"

const WAD = 10n ** 18n

/** `$1,000` for the calculator's whole-dollar amount. */
const usdWhole = (amount: number) => usdCompactAtomic(BigInt(Math.round(amount)) * WAD)

/**
 * What the calculator's start amount would pay at today's rate, shown until the first move. The
 * rate is the port's; with none read yet the tiles give way to one line rather than a guess.
 */
export function EarnPreviewCard({ amount, apy }: { amount: number; apy: number | null }) {
  const per = apy === null ? null : simpleEarnings(amount, apy)
  const days = apy === null ? Infinity : daysToEarn(amount, apy)
  const tiles = per && [
    { label: "Every day", value: per.day, note: "pays out while you sleep" },
    { label: "Every month", value: per.month, note: "about a coffee" },
    { label: "Every year", value: per.year, note: "before compounding" },
  ]
  return (
    <section className="ww-earn-card ww-earn-preview" aria-label="Earnings preview">
      <div className="ww-earn-preview__head">
        What {usdWhole(amount)} earns{apy !== null && ` at ${apyLabel(apy)}`}
        <span>Preview · uses your calculator amount</span>
      </div>
      {tiles ? (
        <div className="ww-earn-tiles">
          {tiles.map((tile) => (
            <div className="ww-earn-tile" key={tile.label}>
              {tile.label}
              <b>{usdBalance(String(tile.value))}</b>
              {tile.note}
            </div>
          ))}
        </div>
      ) : (
        <span className="ww-earn-preview__unavailable">Rate unavailable</span>
      )}
      <div className="ww-earn-milestone">
        <div className="ww-earn-milestone__row">
          <span>
            Next milestone
            <b>First $1.00 in growth</b>
          </span>
          <em>
            {apy === null
              ? "Rate unavailable"
              : Number.isFinite(days)
              ? `${days} ${days === 1 ? "day" : "days"} after you add ${usdWhole(amount)}`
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
