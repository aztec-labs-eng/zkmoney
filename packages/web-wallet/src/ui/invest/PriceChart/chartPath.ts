/** A chart's line and the area under it, as SVG paths in a `width` by `height` box. */
export interface ChartPath {
  line: string
  area: string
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
    return `${(i * step).toFixed(2)},${(height - up * height).toFixed(2)}`
  })
  const line = `M${points.join("L")}`
  return { line, area: `${line}L${width},${height}L0,${height}Z` }
}
