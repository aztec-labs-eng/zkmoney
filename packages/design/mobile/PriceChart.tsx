import { useState } from "react"
import { View, type GestureResponderEvent } from "react-native"
import Svg, { Circle, Defs, Line, LinearGradient, Path, Stop } from "react-native-svg"
import { opacity, size } from "./tokens"
import { usePalette } from "./theme"

/**
 * A price over time as a line with a fade under it, in the credit color when it rose and the bad
 * one when it fell, as the web's Invest chart. A finger on it marks the nearest price and hands its
 * index to `onPoint`, and lifting it hands `undefined`. VoiceOver and TalkBack adjust it as a slider.
 */
export function PriceChart({
  values,
  tone,
  label,
  point,
  pointText,
  onPoint,
}: {
  /** The prices, oldest first, in any one unit. Fewer than two draw nothing. */
  values: readonly number[]
  tone: "up" | "down" | "flat"
  label: string
  /** The index of the marked price, if any. */
  point?: number
  /** The marked price and its time, which VoiceOver reads as the slider's value. */
  pointText?: string
  onPoint(index: number | undefined): void
}) {
  const { color } = usePalette()
  const [width, setWidth] = useState(0)
  const last = values.length - 1
  const path = width > 0 ? chartPath(values, width, size.chart) : undefined
  const stroke = tone === "up" ? color.good : tone === "down" ? color.bad : color.textSecondary
  const marked = point === undefined ? undefined : path?.points[point]
  const pick = (event: GestureResponderEvent) => {
    if (width === 0 || last < 1) return
    const along = Math.min(Math.max(event.nativeEvent.locationX / width, 0), 1)
    onPoint(Math.round(along * last))
  }
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={pointText ? { text: pointText } : undefined}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ nativeEvent }) => {
        const from = point ?? last
        onPoint(
          nativeEvent.actionName === "increment" ? Math.min(from + 1, last) : Math.max(from - 1, 0),
        )
      }}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={pick}
      onResponderMove={pick}
      onResponderRelease={() => onPoint(undefined)}
      onResponderTerminate={() => onPoint(undefined)}
      style={{ height: size.chart }}
    >
      {path && (
        <Svg width={width} height={size.chart}>
          <Defs>
            <LinearGradient id="priceFade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={stroke} stopOpacity={opacity.chartFade} />
              <Stop offset="1" stopColor={stroke} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Path d={path.area} fill="url(#priceFade)" />
          <Path
            d={path.line}
            stroke={stroke}
            strokeWidth={size.chartLine}
            strokeLinejoin="round"
            fill="none"
          />
          {marked && (
            <>
              <Line
                x1={marked.x}
                x2={marked.x}
                y1={0}
                y2={size.chart}
                stroke={color.divider}
                strokeWidth={1}
              />
              <Circle cx={marked.x} cy={marked.y} r={size.chartDot} fill={stroke} />
            </>
          )}
        </Svg>
      )}
    </View>
  )
}

/**
 * The line through `values` in a `width` by `height` box, oldest at the left edge, the lowest on
 * the bottom edge and the highest on the top, inset by the line's width so it is not cut. Equal
 * values draw a level line across the middle.
 */
export function chartPath(values: readonly number[], width: number, height: number) {
  if (values.length < 2) return undefined
  const low = Math.min(...values)
  const span = Math.max(...values) - low
  const inset = size.chartLine
  const step = width / (values.length - 1)
  const points = values.map((value, i) => ({
    x: i * step,
    y: inset + (height - 2 * inset) * (span === 0 ? 0.5 : 1 - (value - low) / span),
  }))
  const line = `M${points.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join("L")}`
  return { line, area: `${line}L${width},${height}L0,${height}Z`, points }
}
