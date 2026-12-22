export interface ChartPath {
  line: string
  area: string
  points: readonly { x: number; y: number }[]
}

const STEPS = 10_000n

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
