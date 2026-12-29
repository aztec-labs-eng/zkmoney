import { useRef, useState } from "react"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { RATE_SCALE } from "@obsidion/core/savingsRate"
import { projectSavings, projectSavingsMonthly } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  PrimaryGradientButton,
  SegmentedControl,
  StackedBarChart,
  StepperField,
} from "@obsidion/web-ds"
import { fmt } from "../../lib/fmt"
import { decimalInput, floorToCents } from "../parts/format"
import { useDomLayoutEffect } from "../parts/useDomEffect"
import { useSession } from "../../session/session"
import copy from "./EarningsCalculator.copy"
import styles from "./EarningsCalculator.module.css"
import { apyPercent } from "@obsidion/wallet-features/flows/savings/apyPercent"

export const CALCULATOR_HORIZONS = [1, 5, 10, 30] as const
export type CalculatorHorizon = (typeof CALCULATOR_HORIZONS)[number]

/** A yearly rate at `RATE_SCALE` from what a user typed as a percent: `3.8`, `3.8%`, `3,8`; clamped 0–100. */
export function parseApyPercent(text: string): bigint {
  if (text.includes("-")) return 0n
  const [whole = "", fraction = ""] = text
    .replace(",", ".")
    .replace(/[^\d.]/g, "")
    .split(".")
  const digits = `${whole || "0"}${fraction.padEnd(16, "0").slice(0, 16)}`
  const rate = BigInt(digits)
  return rate > RATE_SCALE ? RATE_SCALE : rate
}

/** Under a dollar is dust: the calculator starts from a balance only above it. */
const CALCULATOR_DUST = 10n ** BigInt(DEFAULT_DECIMALS)
const DEFAULT_START = 500

/** A bar's room for its label: a year's value label, or a month's three letters. The chart's gap between bars. */
const BAR_MIN_YEAR = 52
const BAR_GAP = 8
/** The narrowest bar the chart draws, unlabeled: past this many, steps group. */
const BAR_MIN = 14

/** One step of the chart and table: a month over the one-year horizon, a year beyond. */
export interface CalculatorStep {
  label: string
  added: number
  earned: number
  balance: number
}

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]

/**
 * The steps for a horizon: twelve months, named from next month on, over one year; else one per
 * year, "Year N". The twelfth month is the one-year figure: both read the same projection.
 */
export function calculatorSteps(
  start: number,
  monthly: number,
  horizon: CalculatorHorizon,
  apy: bigint,
  now: number,
): CalculatorStep[] {
  if (horizon === 1) {
    const thisMonth = new Date(now).getMonth()
    return projectSavingsMonthly(start, monthly, 12, apy).map(({ month, ...rest }) => ({
      label: MONTH_NAMES[(thisMonth + month) % 12],
      ...rest,
    }))
  }
  return projectSavings(start, monthly, horizon, apy).map(({ year, ...rest }) => ({
    label: `Year ${year}`,
    ...rest,
  }))
}
/** Years a bar may stand for, smallest first. */
const GROUP_SIZES = [1, 2, 4, 5, 10] as const
/** How many bars `width` holds with room for their labels; always at least one. */
export const barsThatFit = (width: number, barMin = BAR_MIN_YEAR): number =>
  Math.max(1, Math.floor((width + BAR_GAP) / (barMin + BAR_GAP)))

/**
 * One step per bar while they fit `maxBars`, else one per the smallest group size that does. Each
 * group is the row of its last step; the last group ends at the horizon whatever the size.
 */
export function groupSteps<T>(rows: T[], maxBars: number): T[] {
  if (rows.length === 0) return []
  const size =
    GROUP_SIZES.find((n) => Math.ceil(rows.length / n) <= maxBars) ??
    GROUP_SIZES[GROUP_SIZES.length - 1]
  const grouped: T[] = []
  for (let end = size; end < rows.length; end += size) grouped.push(rows[end - 1])
  grouped.push(rows[rows.length - 1])
  return grouped
}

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

const money = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const typed = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
const years = (n: number) => fmt(n === 1 ? copy.year : copy.years, { n: String(n) })
/** "$15k" on the value axis. */
const tick = (n: number) =>
  n >= 1_000_000 ? `$${n / 1_000_000}M` : n >= 1000 ? `$${n / 1000}k` : `$${n}`

/** What the steppers move the start amount and the monthly top-up by. */
const START_STEP = 100
const MONTHLY_STEP = 10
const MAX_AMOUNT = 1_000_000_000

/** A figure the user types, to the cent; shown as typed until the field blurs. */
function AmountStepper({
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
  const [draft, setDraft] = useState<string>()
  return (
    <StepperField
      label={label}
      value={draft === undefined ? typed(value) : `$${draft}`}
      onChange={(text) => {
        const clean = decimalInput(text.replace(/[$,\s]/g, ""))
        if (!/^\d*(\.\d{0,2})?$/.test(clean)) return
        setDraft(clean)
        onChange(Math.min(MAX_AMOUNT, Number(clean) || 0))
      }}
      onBlur={() => setDraft(undefined)}
      onDecrement={() => {
        setDraft(undefined)
        onChange(Math.max(0, Math.ceil(value / step) * step - step))
      }}
      onIncrement={() => {
        setDraft(undefined)
        onChange(Math.min(MAX_AMOUNT, Math.floor(value / step) * step + step))
      }}
      decrementLabel={fmt(copy.less, { label })}
      incrementLabel={fmt(copy.more, { label })}
      atMinimum={value <= 0}
    />
  )
}

/**
 * What a start amount and a monthly top-up grow to at the Savings rate, year by year. `combined`
 * says the rate is the account's own across its vaults, not the rate Savings offers. `onAdd`, when
 * a move in can go, carries the amount to add into one.
 */
export function EarningsCalculator({
  apy,
  combined,
  balances,
  phone,
  onAdd,
}: {
  apy: bigint | undefined
  combined: boolean
  balances?: CalculatorBalances
  phone: boolean
  onAdd?: (amount: number) => void
}) {
  const now = useStore(useSession().page.wallClock)
  // A balance read after the page opened still fills the field, until the user has typed in it.
  const [typedStart, setStart] = useState<number>()
  const start = typedStart ?? calculatorStart(balances)
  const [monthly, setMonthly] = useState(50)
  const [horizon, setHorizon] = useState<CalculatorHorizon>(10)
  const rows = calculatorSteps(start, monthly, horizon, apy ?? 0n, now)
  // Funds already in Savings are the start, so the next move is a top-up.
  const saved = balances?.savings !== undefined && balances.savings >= CALCULATOR_DUST
  const toAdd = saved ? monthly : start
  // The chart's width decides how many bars it holds; until measured, a phone's ten.
  const chart = useRef<HTMLDivElement>(null)
  const [chartWidth, setChartWidth] = useState<number>()
  useDomLayoutEffect(() => {
    const element = chart.current
    if (!element || typeof ResizeObserver === "undefined") return
    const measure = () => setChartWidth(element.clientWidth || undefined)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const groups = groupSteps(rows, chartWidth === undefined ? 10 : barsThatFit(chartWidth, BAR_MIN))
  const last = rows[rows.length - 1]
  const rate = apy === undefined ? undefined : apyPercent(apy)
  return (
    <div className={styles.card} data-phone={phone || undefined}>
      <div className={styles.summary}>
        <span className={styles.lead}>{copy.couldHave}</span>
        <b className={styles.total} data-testid="calculator-total">
          {money(last.balance)}
        </b>
        <span className={styles.line}>
          {fmt(copy.inYears, { years: years(horizon) })}
          <em className={styles.earned}>
            {fmt(copy.fromEarnings, { amount: money(last.earned) })}
          </em>
          {copy.fromEarningsTail}
        </span>
        {rate && (
          <span className={styles.rate}>
            {fmt(combined ? copy.combinedRate : copy.offeredRate, { apy: rate })}
          </span>
        )}
      </div>
      <div className={styles.chart} ref={chart}>
        <StackedBarChart
          series={[
            { label: copy.added, tone: "brand" },
            { label: copy.earnings, tone: "positive" },
          ]}
          bars={groups.map((row) => ({ label: row.label, values: [row.added, row.earned] }))}
          ariaLabel={fmt(horizon === 1 ? copy.chartMonths : copy.chartYears, {
            years: years(horizon),
          })}
          formatValue={money}
          formatTick={phone ? undefined : tick}
          size={phone ? "sm" : "md"}
        />
        <div className={phone ? undefined : styles.horizons}>
          <SegmentedControl
            variant="pills"
            ariaLabel={copy.horizon}
            options={CALCULATOR_HORIZONS.map((h) => ({ value: String(h), label: `${h}Y` }))}
            value={String(horizon)}
            onChange={(value) => setHorizon(Number(value) as CalculatorHorizon)}
          />
        </div>
      </div>
      <div className={styles.fields}>
        <AmountStepper label={copy.start} value={start} step={START_STEP} onChange={setStart} />
        <AmountStepper
          label={copy.monthly}
          value={monthly}
          step={MONTHLY_STEP}
          onChange={setMonthly}
        />
      </div>
      <p className={styles.note}>
        {fmt(copy.note, { rate: rate ? fmt(copy.noteRate, { apy: rate }) : copy.noteNoRate })}
      </p>
      {onAdd && (
        <div className={styles.action}>
          <PrimaryGradientButton
            title={copy.add}
            onClick={() => onAdd(toAdd)}
            style={{ width: "100%" }}
          />
        </div>
      )}
    </div>
  )
}
