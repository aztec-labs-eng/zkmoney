import { useId } from "react"
import { chartPath } from "./chartPath"
import styles from "./PriceChart.module.css"

const WIDTH = 720
const HEIGHT = 180

/** A price over time as a line with a fade under it, colored by whether it rose or fell. */
export function PriceChart({
  prices,
  tone,
  label,
}: {
  /** The prices, oldest first, in any one unit. */
  prices: readonly bigint[]
  tone: "up" | "down" | "flat"
  label: string
}) {
  const fade = useId()
  const path = chartPath(prices, WIDTH, HEIGHT)
  if (!path) return null
  return (
    <svg
      className={`${styles.chart} ${styles[tone]}`}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      data-testid="invest-chart"
    >
      <defs>
        <linearGradient id={fade} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.22" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={path.area} fill={`url(#${fade})`} />
      <path d={path.line} className={styles.line} />
    </svg>
  )
}
