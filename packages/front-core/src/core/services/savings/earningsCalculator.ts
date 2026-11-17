import { RATE_SCALE } from "../holdings/holdingFigures"
import { projectSavings, projectSavingsMonthly } from "./savingsMath"

export const CALCULATOR_HORIZONS = [1, 5, 10] as const
export type CalculatorHorizon = (typeof CALCULATOR_HORIZONS)[number]

/** A tenth of a percent at `RATE_SCALE`. */
const TENTH_PERCENT = RATE_SCALE / 1000n

/** `5.5%` from a yearly rate at `RATE_SCALE`, to the nearest tenth. */
export function apyPercent(rate: bigint): string {
  const tenths = (rate + TENTH_PERCENT / 2n) / TENTH_PERCENT
  return `${tenths / 10n}.${tenths % 10n}%`
}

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
  now = Date.now(),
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
