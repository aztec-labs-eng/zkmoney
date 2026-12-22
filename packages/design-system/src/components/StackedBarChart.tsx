export interface StackedBarSeries {
  label: string
  tone: "brand" | "positive"
}

export interface StackedBar {
  label: string
  values: readonly number[]
}

export interface StackedBarChartProps {
  series: readonly StackedBarSeries[]
  bars: readonly StackedBar[]
  ariaLabel: string
  formatValue: (value: number) => string
  formatTick?: (value: number) => string
  size?: "md" | "sm"
}

const NICE_STEPS = [1, 2, 2.5, 5]
const TICKS = 3

export function chartTicks(max: number): number[] {
  if (!(max > 0)) return [0]
  const raw = max / TICKS
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = (NICE_STEPS.find((n) => n * power >= raw) ?? 10) * power
  const count = Math.ceil(max / step)
  return Array.from({ length: count + 1 }, (_, i) => i * step)
}

export function StackedBarChart({
  series,
  bars,
  ariaLabel,
  formatValue,
  formatTick,
  size = "md",
}: StackedBarChartProps) {
  const totals = bars.map((bar) => bar.values.reduce((sum, v) => sum + Math.max(0, v), 0))
  const ticks = chartTicks(Math.max(0, ...totals))
  const top = ticks[ticks.length - 1] || 1
  const first = bars[0]
  const last = bars[bars.length - 1]
  return (
    <div className={`zkm-bar-chart zkm-bar-chart--${size}`}>
      <ul className="zkm-bar-chart__legend" aria-hidden>
        {series.map((s) => (
          <li key={s.label} className="zkm-bar-chart__key">
            <i className="zkm-bar-chart__swatch" data-tone={s.tone} aria-hidden />
            {s.label}
          </li>
        ))}
      </ul>
      <table className="zkm-bar-chart__table">
        <caption>{ariaLabel}</caption>
        <thead>
          <tr>
            <td />
            {series.map((s) => (
              <th key={s.label} scope="col">
                {s.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {bars.map((bar) => (
            <tr key={bar.label}>
              <th scope="row">{bar.label}</th>
              {series.map((s, i) => (
                <td key={s.label}>{formatValue(bar.values[i] ?? 0)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="zkm-bar-chart__plot" aria-hidden>
        {formatTick && (
          <span className="zkm-bar-chart__axis" aria-hidden>
            {[...ticks].reverse().map((tick) => (
              <span key={tick}>{formatTick(tick)}</span>
            ))}
          </span>
        )}
        <div className="zkm-bar-chart__bars">
          {bars.map((bar) => (
            <span key={bar.label} className="zkm-bar-chart__bar">
              {[...bar.values.keys()]
                .reverse()
                .map((i) =>
                  bar.values[i] > 0 ? (
                    <i
                      key={i}
                      className="zkm-bar-chart__segment"
                      data-tone={series[i]?.tone}
                      style={{ height: `${(100 * bar.values[i]) / top}%` }}
                    />
                  ) : null,
                )}
            </span>
          ))}
        </div>
      </div>
      {first && (
        <span
          className={
            formatTick ? "zkm-bar-chart__span zkm-bar-chart__span--axis" : "zkm-bar-chart__span"
          }
          aria-hidden
        >
          <span>{first.label}</span>
          {last !== first && <span>{last.label}</span>}
        </span>
      )}
    </div>
  )
}
