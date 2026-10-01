import { useState } from "react"
import { projectSeries } from "@obsidion/front-core"
import { usdBalance } from "../../ui/format"
import { usdKilo } from "./earnFormat"

/** Horizons the chart offers, each drawn as ten bars, or one per month for the year. */
const HORIZONS = [1, 5, 10] as const
type Horizon = (typeof HORIZONS)[number]
const GRID_LINES = 5

function bars(start: number, monthly: number, years: Horizon, apy: number) {
  const series = projectSeries(start, monthly, years, apy)
  const count = years === 1 ? 12 : 10
  const step = series.length / count
  return Array.from({ length: count }, (_, i) => series[Math.round((i + 1) * step) - 1])
}

const monthLabel = (months: number) => (months % 12 === 0 ? `${months / 12}Y` : `${months}M`)

function AmountField({
  label,
  value,
  step,
  onChange,
}: {
  label: string
  value: number
  step: number
  onChange: (n: number) => void
}) {
  const set = (n: number) => onChange(Math.max(0, Math.min(Math.round(n), 1_000_000_000)))
  return (
    <label className="ww-earn-field">
      <span>{label}</span>
      <span className="ww-earn-field__box">
        <input
          inputMode="numeric"
          aria-label={label}
          value={`$${value}`}
          onChange={(e) => set(Number(e.target.value.replace(/[^\d]/g, "")) || 0)}
        />
        <span className="ww-earn-stepper">
          <button
            type="button"
            className="zkm-btn-reset"
            aria-label={`${label}: less`}
            onClick={() => set(value - step)}
          >
            −
          </button>
          <button
            type="button"
            className="zkm-btn-reset"
            aria-label={`${label}: more`}
            onClick={() => set(value + step)}
          >
            +
          </button>
        </span>
      </span>
    </label>
  )
}

/**
 * Projections at the port's rate. With no rate read yet the bars show contributions alone and the
 * caption says so.
 */
export function EarningsCalculator({
  start,
  onStartChange,
  apy,
  monthly: monthlyProp,
  onMonthlyChange,
  horizon: horizonProp,
  onHorizonChange,
}: {
  start: number
  onStartChange: (n: number) => void
  apy: number | null
  monthly?: number
  onMonthlyChange?: (n: number) => void
  horizon?: Horizon
  onHorizonChange?: (h: Horizon) => void
}) {
  // Uncontrolled defaults keep the screen's state to what other cards read (the start amount).
  const [monthly, setMonthly] = useLocal(100, monthlyProp, onMonthlyChange)
  const [horizon, setHorizon] = useLocal<Horizon>(1, horizonProp, onHorizonChange)
  const points = bars(start, monthly, horizon, apy ?? 0)
  const last = points[points.length - 1]
  const max = Math.max(last.total, 1)
  const earnings = last.total - last.contributions

  return (
    <section className="ww-earn-calc" aria-label="Earnings calculator">
      <div className="ww-earn-calc__controls">
        <div className="ww-earn-calc__headline">
          <span>Earnings calculator</span>
          <b data-testid="calculator-total">{usdBalance(String(last.total))}</b>
          <small>
            In {horizon} {horizon === 1 ? "year" : "years"}
            {apy === null
              ? ", based on contributions only. Rate unavailable."
              : `, including ${usdBalance(
                  String(earnings),
                )} in earnings with automatic compounding at today's rate.`}
          </small>
        </div>
        <div className="ww-earn-calc__inputs">
          <AmountField label="Start with" value={start} step={100} onChange={onStartChange} />
          <AmountField label="Add every month" value={monthly} step={25} onChange={setMonthly} />
        </div>
      </div>
      <div className="ww-earn-calc__chart">
        <div
          className="ww-earn-chart"
          role="img"
          aria-label={`Projected balance over ${horizon} years`}
        >
          <div className="ww-earn-chart__plot">
            {Array.from({ length: GRID_LINES }, (_, i) => {
              const k = i + 1
              return (
                <div
                  key={k}
                  className="ww-earn-chart__grid"
                  style={{ top: `${100 - (100 * k) / GRID_LINES}%` }}
                >
                  <span>{usdKilo((max * k) / GRID_LINES)}</span>
                </div>
              )
            })}
            <div className="ww-earn-chart__bars">
              {points.map((p) => (
                <div
                  className="ww-earn-bar"
                  key={p.months}
                  title={`${monthLabel(p.months)}: ${usdBalance(String(p.total))}`}
                >
                  <i
                    className="ww-earn-bar__growth"
                    style={{ height: `${((p.total - p.contributions) / max) * 100}%` }}
                  />
                  <i
                    className="ww-earn-bar__contributions"
                    style={{ height: `${(p.contributions / max) * 100}%` }}
                  />
                </div>
              ))}
            </div>
          </div>
          <div className="ww-earn-chart__dots" aria-hidden>
            {points.map((p) => (
              <i key={p.months} />
            ))}
          </div>
          <div className="ww-earn-chart__axis" aria-hidden>
            <span>{monthLabel(points[0].months)}</span>
            <b>Future projection</b>
            <span>{monthLabel(last.months)}</span>
          </div>
        </div>
        <div className="ww-earn-calc__horizon" role="group" aria-label="Horizon">
          {HORIZONS.map((h) => (
            <button
              key={h}
              type="button"
              className="zkm-btn-reset ww-earn-chip"
              aria-pressed={horizon === h}
              onClick={() => setHorizon(h)}
            >
              {h}Y
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}

function useLocal<T>(
  initial: T,
  controlled: T | undefined,
  onChange?: (v: T) => void,
): [T, (v: T) => void] {
  const [local, setLocal] = useState(initial)
  const value = controlled ?? local
  return [
    value,
    (v: T) => {
      setLocal(v)
      onChange?.(v)
    },
  ]
}
