import { useState } from "react"
import { rowTimestamp, usdBalance } from "../../ui/format"
import type { EarnEntry } from "./earnLedger"

const METRICS = ["Total rewards", "Balance value"] as const
type Metric = (typeof METRICS)[number]
const RANGES = { "all": "All time", "30d": "30 days", "7d": "7 days" } as const
type Range = keyof typeof RANGES
const RANGE_MS: Record<Range, number> = { "all": Infinity, "30d": 30 * 864e5, "7d": 7 * 864e5 }

const ROW: Record<EarnEntry["kind"], { title: string; route: string; sign: "+" | "-" }> = {
  "transfer-in": { title: "Balance transfer", route: "Home → Earn", sign: "+" },
  "transfer-out": { title: "Balance transfer", route: "Earn → Home", sign: "-" },
  "reward": { title: "Earn", route: "Rewards → Earn", sign: "+" },
}

/** The ledger's rows: every move between Home and Earn, and each booked reward. */
export function EarnHistoryCard({
  entries,
  now = Date.now(),
}: {
  entries: EarnEntry[]
  now?: number
}) {
  const [metric, setMetric] = useState<Metric>("Total rewards")
  const [range, setRange] = useState<Range>("all")
  const visible = entries.filter(
    (e) => now - e.at <= RANGE_MS[range] && (metric === "Total rewards" || e.kind !== "reward"),
  )
  return (
    <section className="ww-earn-card ww-earn-history" aria-label="Earn history">
      <div className="ww-earn-history__controls">
        <div className="ww-earn-seg" role="group" aria-label="Show">
          {METRICS.map((m) => (
            <button
              key={m}
              type="button"
              className="zkm-btn-reset"
              aria-pressed={metric === m}
              onClick={() => setMetric(m)}
            >
              {m}
            </button>
          ))}
        </div>
        <select
          className="ww-earn-range"
          aria-label="Period"
          value={range}
          onChange={(e) => setRange(e.target.value as Range)}
        >
          {(Object.keys(RANGES) as Range[]).map((key) => (
            <option key={key} value={key}>
              {RANGES[key]}
            </option>
          ))}
        </select>
      </div>
      <div className="ww-earn-history__list">
        {visible.map((entry) => {
          const row = ROW[entry.kind]
          const amount = usdBalance(String(Math.round(entry.amount * 100) / 100))
          return (
            <div className="ww-earn-row" key={entry.id}>
              <span className="ww-earn-row__who">
                <span className="ww-earn-row__avatar" aria-hidden>
                  E
                </span>
                <span className="ww-earn-row__text">
                  <b>{row.title}</b>
                  <span>{row.route}</span>
                </span>
              </span>
              <span className="ww-earn-row__amount">
                <b data-positive={entry.kind === "reward" || undefined}>{`${row.sign}${amount}`}</b>
                <span>{rowTimestamp(entry.at)}</span>
              </span>
            </div>
          )
        })}
        {visible.length === 0 && (
          <span className="ww-earn-history__empty">Nothing in this period.</span>
        )}
      </div>
    </section>
  )
}
