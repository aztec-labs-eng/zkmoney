import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { projectSavings, type SavingsProjectionYear } from "@obsidion/front-core"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { floorToCents } from "../../ui/format"
import { Modal } from "../../ui/Modal"

export const CALCULATOR_HORIZONS = [1, 5, 10, 20] as const
export type CalculatorHorizon = (typeof CALCULATOR_HORIZONS)[number]

/** `5.5%` from a yearly fraction. */
export const apyPercent = (apy: number) => `${(apy * 100).toFixed(1)}%`

/** Under a dollar is dust: the calculator starts from a balance only above it. */
export const CALCULATOR_DUST = 10n ** BigInt(DEFAULT_DECIMALS)
const DEFAULT_START = 500

/** A bar's room for its value label, and the chart's gap between bars. */
const BAR_MIN = 52
const BAR_GAP = 8
/** Years a bar may stand for, smallest first. */
export const GROUP_SIZES = [1, 2, 4, 5, 10] as const
/** How many bars `width` holds with room for their labels; always at least one. */
export const barsThatFit = (width: number): number =>
  Math.max(1, Math.floor((width + BAR_GAP) / (BAR_MIN + BAR_GAP)))

/**
 * One row per year while they fit `maxBars`, else one per the smallest group size that does. Each
 * group is the row of its last year; the last group ends at the horizon whatever the size.
 */
export function groupYears(
  rows: SavingsProjectionYear[],
  maxBars: number,
): SavingsProjectionYear[] {
  if (rows.length === 0) return []
  const size =
    GROUP_SIZES.find((n) => Math.ceil(rows.length / n) <= maxBars) ??
    GROUP_SIZES[GROUP_SIZES.length - 1]
  const grouped: SavingsProjectionYear[] = []
  for (let end = size; end < rows.length; end += size) grouped.push(rows[end - 1])
  grouped.push(rows[rows.length - 1])
  return grouped
}

/** Pixels an 11 px value label needs, by its characters. */
const labelWidth = (text: string) => text.length * 6.5

/** The balances the calculator may start from, in base units; unknown while unread. */
export interface CalculatorBalances {
  /** The Savings position's value. */
  savings?: bigint
  /** Main's DAI. */
  main?: bigint
}

/**
 * The starting amount: the Savings balance, else Main's DAI, each to the cent and only above dust;
 * else the default.
 */
export function calculatorStart(balances: CalculatorBalances = {}): number {
  for (const balance of [balances.savings, balances.main]) {
    if (balance !== undefined && balance >= CALCULATOR_DUST) {
      return Number(floorToCents(balance, DEFAULT_DECIMALS))
    }
  }
  return DEFAULT_START
}

const whole = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`
const years = (n: number) => `${n} ${n === 1 ? "year" : "years"}`

function AmountField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (n: number) => void
}) {
  return (
    <label className="ww-calc__field">
      <span>{label}</span>
      <span className="ww-calc__box">
        <input
          inputMode="numeric"
          aria-label={label}
          value={`$${value}`}
          onChange={(e) =>
            onChange(Math.min(1_000_000_000, Number(e.target.value.replace(/[^\d]/g, "")) || 0))
          }
        />
        <small>USD</small>
      </span>
    </label>
  )
}

/** What a start amount and a monthly top-up grow to at today's rate, year by year. */
export function EarningsCalculator({
  apy,
  balances,
  onMove,
}: {
  apy: number | undefined
  balances?: CalculatorBalances
  onMove: (amount: number) => void
}) {
  const [start, setStart] = useState(() => calculatorStart(balances))
  // A balance read after the sheet opened still fills the field, until the user has typed in it.
  const touched = useRef(false)
  useEffect(() => {
    if (!touched.current) setStart(calculatorStart(balances))
  }, [balances?.savings, balances?.main]) // eslint-disable-line react-hooks/exhaustive-deps
  const [monthly, setMonthly] = useState(50)
  const [horizon, setHorizon] = useState<CalculatorHorizon>(5)
  const rows = projectSavings(start, monthly, horizon, apy ?? 0)
  // The chart's width decides how many bars it holds; until measured, a phone's five.
  const chart = useRef<HTMLDivElement>(null)
  const [chartWidth, setChartWidth] = useState<number>()
  useLayoutEffect(() => {
    const element = chart.current
    if (!element || typeof ResizeObserver === "undefined") return
    const measure = () => setChartWidth(element.clientWidth || undefined)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const groups = groupYears(rows, chartWidth === undefined ? 5 : barsThatFit(chartWidth))
  const barWidth =
    chartWidth === undefined
      ? BAR_MIN
      : (chartWidth - BAR_GAP * (groups.length - 1)) / groups.length
  // A label every bar while they fit, else every second, third, …; the last bar keeps its label.
  const labelStep = Math.max(
    1,
    Math.ceil(Math.max(...groups.map((row) => labelWidth(whole(row.balance)))) / barWidth),
  )
  const last = rows[rows.length - 1]
  const peak = Math.max(last.balance, 1)
  const rateLabel = apy === undefined ? "the current rate" : `${apyPercent(apy)} APY`
  return (
    <div className="ww-calc">
      <div className="ww-calc__fields">
        <AmountField
          label="Starting amount"
          value={start}
          onChange={(n) => {
            touched.current = true
            setStart(n)
          }}
        />
        <AmountField label="Monthly top-up" value={monthly} onChange={setMonthly} />
        <label className="ww-calc__field">
          <span>Rate</span>
          <span className="ww-calc__box">
            <input readOnly aria-label="Rate" value={apy === undefined ? "—" : apyPercent(apy)} />
            <small>current APY</small>
          </span>
        </label>
      </div>
      <div className="ww-calc__horizon" role="group" aria-label="Horizon">
        {CALCULATOR_HORIZONS.map((h) => (
          <button
            key={h}
            type="button"
            className="zkm-btn-reset"
            aria-pressed={horizon === h}
            onClick={() => setHorizon(h)}
          >
            {years(h)}
          </button>
        ))}
      </div>
      <div className="ww-calc__result">
        <small>In {years(horizon)} you'd have</small>
        <b data-testid="calculator-total">{whole(last.balance)}</b>
        <span className="ww-calc__legend">
          <i data-kind="added" /> You add {whole(last.added)}
          <i data-kind="earned" /> You earn {whole(last.earned)}
        </span>
      </div>
      <div
        ref={chart}
        className="ww-calc__bars"
        role="img"
        aria-label={`Balance by year over ${years(horizon)}`}
      >
        {groups.map((row, index) => (
          <div
            className="ww-calc__bar"
            key={row.year}
            style={{ height: `${(100 * row.balance) / peak}%` }}
          >
            <span>
              {(groups.length - 1 - index) % labelStep === 0 ? whole(row.balance) : "\u00a0"}
            </span>
            <i data-kind="earned" style={{ flexGrow: row.earned }} />
            <i data-kind="added" style={{ flexGrow: row.added }} />
            <small>Year {row.year}</small>
          </div>
        ))}
      </div>
      <table className="ww-calc__table">
        <thead>
          <tr>
            <th>Year</th>
            <th>Added</th>
            <th>Earned</th>
            <th>Balance</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((row) => (
            <tr key={row.year}>
              <td>Year {row.year}</td>
              <td>{whole(row.added)}</td>
              <td>
                <em>+{whole(row.earned)}</em>
              </td>
              <td>{whole(row.balance)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="ww-sheet__note">
        Projection assumes {rateLabel} holds and rewards compound daily. The rate is variable, so
        real earnings will differ.
      </p>
      <PrimaryGradientButton
        title={`Move ${whole(start)} to Savings`}
        isDisabled={start <= 0}
        onClick={() => onMove(start)}
        style={{ width: "100%" }}
      />
    </div>
  )
}

/** The calculator's year-by-year sheet. `onMove` carries the start amount into a move. */
export function EarningsCalculatorSheet({
  apy,
  balances,
  onMove,
  onClose,
}: {
  apy: number | undefined
  balances?: CalculatorBalances
  onMove: (amount: number) => void
  onClose: () => void
}) {
  return (
    <Modal
      variant="bare"
      label="Earnings calculator"
      className="ww-deposit-warning ww-sheet--detail ww-savings-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <GradientText size={24} weight={700}>
        Earnings calculator
      </GradientText>
      <EarningsCalculator apy={apy} balances={balances} onMove={onMove} />
    </Modal>
  )
}
