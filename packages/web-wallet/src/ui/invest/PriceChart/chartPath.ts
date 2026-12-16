/** A chart's line and the area under it, as SVG paths in a `width` by `height` box. */
export interface ChartPath {
  line: string
  area: string
  /** Each price's place in the box, in the order of the prices. */
  points: readonly { x: number; y: number }[]
}

/** How finely a price's place between the lowest and the highest is drawn. */
const STEPS = 10_000n

/**
 * The path through `prices`, oldest at the left edge and newest at the right, the lowest on the
 * bottom edge and the highest on the top. Fewer than two prices draw nothing, and equal prices
 * draw a level line across the middle.
 */
export function chartPath(
  prices: readonly bigint[],
  width: number,
  height: number,
): ChartPath | undefined {
  if (prices.length < 2) return undefined
  const low = prices.reduce((a, b) => (b < a ? b : a))
  const span = prices.reduce((a, b) => (b > a ? b : a)) - low
  const step = width / (prices.length - 1)
  const points = prices.map((price, i) => {
    const up = span === 0n ? 0.5 : Number(((price - low) * STEPS) / span) / Number(STEPS)
    return { x: i * step, y: height - up * height }
  })
  const line = `M${points.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join("L")}`
  return { line, area: `${line}L${width},${height}L0,${height}Z`, points }
}
