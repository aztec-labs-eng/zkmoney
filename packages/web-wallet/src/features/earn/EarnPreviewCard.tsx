import type { ReactNode } from "react"
import { apyLabel, projectLumpSum } from "@obsidion/front-core"
import { usdBalance } from "../../ui/format"
import { usdCompactAtomic } from "./earnFormat"

const WAD = 10n ** 18n

/** `$1,000` for the calculator's whole-dollar amount. */
const usdWhole = (amount: number) => usdCompactAtomic(BigInt(Math.round(amount)) * WAD)

/**
 * What the calculator's start amount would pay at today's rate, shown until the first move. The
 * rate is the port's; with none read yet the tiles give way to one line rather than a guess.
 */
export function EarnPreviewCard({
  amount,
  apy,
  children,
}: {
  amount: number
  apy: number | null
  children: ReactNode
}) {
  const per =
    apy === null
      ? null
      : {
          day: projectLumpSum(amount, 1 / 365, apy) - amount,
          month: projectLumpSum(amount, 1 / 12, apy) - amount,
          year: projectLumpSum(amount, 1, apy) - amount,
        }
  const tiles = per && [
    { label: "After a day", value: per.day, note: "automatically compounded" },
    { label: "After a month", value: per.month, note: "automatically compounded" },
    { label: "After a year", value: per.year, note: "automatically compounded" },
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
      {children}
      <div className="ww-earn-preview__divider" />
      <div className="ww-earn-preview__history">
        History
        <span>No transactions yet</span>
      </div>
    </section>
  )
}
