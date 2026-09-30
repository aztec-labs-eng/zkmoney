import { useState } from "react"
import { ComingSoonPill } from "@obsidion/web-ds"
import { projectSeries } from "@obsidion/front-core"
import { usdBalance } from "../../ui/format"
import { usdKilo } from "./earnFormat"

/** Horizons the chart offers, each drawn as ten bars, or one per month for the year. */
const HORIZONS = [1, 5, 10, 30] as const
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
 * caption says so. The cents note is a switch only where the rail can sweep cents
 * (`centsEnabled`); elsewhere it reads as coming soon and saves nothing.
 */
export function EarningsCalculator({
  start,
  onStartChange,
  apy,
  centsEnabled,
  includeCents = false,
  onIncludeCents,
  monthly: monthlyProp,
  onMonthlyChange,
  horizon: horizonProp,
  onHorizonChange,
}: {
  start: number
  onStartChange: (n: number) => void
  apy: number | null
  centsEnabled: boolean
  includeCents?: boolean
  onIncludeCents?: (on: boolean) => void
  monthly?: number
  onMonthlyChange?: (n: number) => void
  horizon?: Horizon
  onHorizonChange?: (h: Horizon) => void
}) {
  // Uncontrolled defaults keep the screen's state to what other cards read (the start amount).
  const [monthly, setMonthly] = useLocal(100, monthlyProp, onMonthlyChange)
  const [horizon, setHorizon] = useLocal<Horizon>(10, horizonProp, onHorizonChange)
  const points = bars(start, monthly, horizon, apy ?? 0)
  const last = points[points.length - 1]
  const max = Math.max(last.total, 1)
  const earnings = last.total - last.contributions
  const cents = centsEnabled && includeCents

  return (
    <section className="ww-earn-calc" aria-label="Earnings calculator">
      <div className="ww-earn-calc__controls">
        <div className="ww-earn-calc__headline">
          <span>Earnings calculator</span>
          <b data-testid="calculator-total">{usdBalance(String(last.total))}</b>
          <small>
            in {horizon} {horizon === 1 ? "year" : "years"} · {usdBalance(String(earnings))} from
            earnings · {apy === null ? "rate unavailable" : "at today's rate"}
          </small>
        </div>
        <div className="ww-earn-calc__inputs">
          <AmountField label="Start with" value={start} step={100} onChange={onStartChange} />
          <AmountField label="Add every month" value={monthly} step={25} onChange={setMonthly} />
          <button
            type="button"
            className="zkm-btn-reset ww-earn-calc__note"
            aria-pressed={cents}
            disabled={!centsEnabled}
            title={centsEnabled ? undefined : "Coming soon"}
            onClick={() => onIncludeCents?.(!cents)}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
              <path d="M12.92 10.07a5.33 5.33 0 0 0-7.56-6.7L4.69 2.21a6.67 6.67 0 0 1 9.83 7.88l1.06.6-3.14 1.5-.42-3.46 .9.5Zm-9.84-4.14a5.33 5.33 0 0 0 7.56 6.7l.67 1.16a6.67 6.67 0 0 1-9.83-7.88l-1.06-.6 3.14-1.5.42 3.46-.9-.5Z" />
            </svg>
            {cents
              ? "Cents from your Home balance top up Earn automatically."
              : "Easily enable cents for automatic top-ups from your Home balance."}
            {!centsEnabled && <ComingSoonPill />}
          </button>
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
