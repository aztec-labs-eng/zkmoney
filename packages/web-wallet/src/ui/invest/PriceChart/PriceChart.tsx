import { useId, type KeyboardEvent, type PointerEvent } from "react"
import { chartPath } from "./chartPath"
import styles from "./PriceChart.module.css"

const WIDTH = 720
const HEIGHT = 180

export function PriceChart({
  prices,
  tone,
  label,
  point,
  pointText,
  onPoint,
}: {
  prices: readonly bigint[]
  tone: "up" | "down" | "flat"
  label: string
  point?: number
  pointText?: string
  onPoint: (index: number | undefined) => void
}) {
  const fade = useId()
  const path = chartPath(prices, WIDTH, HEIGHT)
  if (!path) return null
  const marked = point === undefined ? undefined : path.points[point]
  const nearest = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const along = Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1)
    onPoint(Math.round(along * (prices.length - 1)))
  }
  const last = prices.length - 1
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = point ?? last
    const to =
      event.key === "ArrowLeft" || event.key === "ArrowDown"
        ? Math.max(from - 1, 0)
        : event.key === "ArrowRight" || event.key === "ArrowUp"
        ? Math.min(from + 1, last)
        : event.key === "Home"
        ? 0
        : event.key === "End"
        ? last
        : undefined
    if (to === undefined) return
    event.preventDefault()
    onPoint(to)
  }
  return (
    <div
      className={`${styles.frame} ${styles[tone]}`}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={point ?? last}
      aria-valuetext={pointText}
      onKeyDown={step}
      onBlur={() => onPoint(undefined)}
      onPointerDown={nearest}
      onPointerMove={nearest}
      onPointerLeave={() => onPoint(undefined)}
      onPointerCancel={() => onPoint(undefined)}
    >
      <svg
        className={styles.chart}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        aria-hidden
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
      {marked && (
        <>
          <span className={styles.cursor} style={{ left: `${(marked.x / WIDTH) * 100}%` }} />
          <span
            className={styles.dot}
            style={{ left: `${(marked.x / WIDTH) * 100}%`, top: `${(marked.y / HEIGHT) * 100}%` }}
          />
        </>
      )}
    </div>
  )
}
