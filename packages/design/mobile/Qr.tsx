import { useMemo } from "react"
import { StyleSheet, View } from "react-native"
import Svg, { Path, Rect } from "react-native-svg"
import { encode } from "uqr"
import { BrandTile } from "./BrandTile"
import { copy } from "./Qr.copy"
import { GradientSpinner } from "./Spinner"
import { Text } from "./Text"
import { space } from "./tokens"
import { usePalette } from "./theme"

const FINDER = 7
/** The logo's clear zone as a share of the code's width; ECC level H forgives up to 30% of the area. */
const LOGO_SHARE = 0.24
const DOT = 0.44

/**
 * The web wallet's `StyledQr`: round modules and rounded finder corners, with the app's tile in the
 * middle as the redesign draws it, on white so any camera reads it. `value` is what a scanner gets,
 * unchanged.
 */
export function Qr({
  value,
  size,
  busy,
  label,
}: {
  value: string
  size: number
  /** A spinner in the logo's place, while the code is about to change. */
  busy?: boolean
  label: string
}) {
  const { color } = usePalette()
  const art = useMemo(() => {
    let code: ReturnType<typeof encode>
    try {
      code = encode(value, { ecc: "H", border: 0 })
    } catch {
      // Past a code's capacity: no code, rather than a crash.
      return undefined
    }
    const { data, size: n } = code
    const logo = Math.round(n * LOGO_SHARE)
    const start = Math.floor((n - logo) / 2)
    const inLogo = (x: number, y: number) =>
      x >= start && x < start + logo && y >= start && y < start + logo
    const inFinder = (x: number, y: number) => {
      const left = x < FINDER
      const top = y < FINDER
      return (left && top) || (x >= n - FINDER && top) || (left && y >= n - FINDER)
    }
    // Every module in one path: thousands of circles would each be a native view.
    let dots = ""
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (!data[y]![x] || inFinder(x, y) || inLogo(x, y)) continue
        const cx = x + 0.5 - DOT
        const cy = y + 0.5
        dots += `M${cx} ${cy}a${DOT} ${DOT} 0 1 0 ${DOT * 2} 0a${DOT} ${DOT} 0 1 0 ${-DOT * 2} 0`
      }
    }
    return { n, logo, start, dots }
  }, [value])
  if (!art) {
    return (
      <View style={[styles.tooLong, { width: size, height: size }]} accessible>
        <Text variant="caption" tone="dark" align="center">
          {copy.tooLong}
        </Text>
      </View>
    )
  }
  const { n, logo, start } = art
  const corners: [number, number][] = [
    [0, 0],
    [n - FINDER, 0],
    [0, n - FINDER],
  ]
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label}>
      <Svg width={size} height={size} viewBox={`0 0 ${n} ${n}`}>
        {corners.map(([x, y]) => (
          <Finder key={`${x}-${y}`} x={x} y={y} />
        ))}
        <Path d={art.dots} fill={color.qrDark} />
        <Rect x={start} y={start} width={logo} height={logo} fill={color.white} />
      </Svg>
      <View
        style={[
          styles.middle,
          {
            left: (start / n) * size,
            top: (start / n) * size,
            width: (logo / n) * size,
            height: (logo / n) * size,
          },
        ]}
      >
        {busy ? (
          <GradientSpinner size={size * 0.16} />
        ) : (
          <BrandTile size={((logo - 1) / n) * size} />
        )}
      </View>
    </View>
  )
}

function Finder({ x, y }: { x: number; y: number }) {
  const { color } = usePalette()
  return (
    <>
      <Rect x={x} y={y} width={7} height={7} rx={1.75} fill={color.qrDark} />
      <Rect x={x + 1} y={y + 1} width={5} height={5} rx={1.1} fill={color.white} />
      <Rect x={x + 2} y={y + 2} width={3} height={3} rx={0.9} fill={color.qrDark} />
    </>
  )
}

const styles = StyleSheet.create({
  middle: { position: "absolute", alignItems: "center", justifyContent: "center" },
  tooLong: { alignItems: "center", justifyContent: "center", padding: space[12] },
})
