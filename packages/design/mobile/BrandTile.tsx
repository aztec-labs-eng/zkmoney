import { useEffect, useRef, useState, type ComponentProps } from "react"
import { AccessibilityInfo, Animated, Easing, Image, StyleSheet, Text, View } from "react-native"
import Svg, { Path } from "react-native-svg"
import { radius, type } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/** The web tile's side, which the art below is laid out on. */
const SIDE = 44
/** From the tile's edge to the track, the track's width, and the space between two segments. */
const GAP = 10
const STROKE = 4
const SPACING = 8
/** How far the track reaches past the tile on each side. */
const OUTSET = GAP + STROKE

/** One step on the tile's track: still to come, running, finished, or held by a wait or a failure. */
export type TrackSegment = "next" | "now" | "done" | "warn" | "bad"

export interface BrandTileProps {
  size?: number
  /**
   * A track around the tile in four quarters, one step each, clockwise from the top's middle. The
   * tile keeps its size and its center, and the track adds 14 points on each side.
   */
  track?: readonly [TrackSegment, TrackSegment, TrackSegment, TrackSegment]
}

/** The app's tile: "zk." over "money" on the glow, as the web wallet draws it, at `size` points. */
export function BrandTile({ size = SIDE, track }: BrandTileProps) {
  const styles = useStyles()
  const offset = (size - SIDE) / 2
  const tile = (
    <View style={{ width: size, height: size }}>
      <View
        style={[styles.tile, { left: offset, top: offset, transform: [{ scale: size / SIDE }] }]}
      >
        <Image source={require("./assets/app-icon-glow.webp")} style={styles.art} />
        <Text allowFontScaling={false} style={[styles.text, { top: 13 }]}>
          zk.
        </Text>
        <Text allowFontScaling={false} style={[styles.text, { top: 21 }]}>
          money
        </Text>
      </View>
    </View>
  )
  if (!track) return tile
  const outer = size + 2 * OUTSET
  return (
    <View style={[styles.tracked, { width: outer, height: outer }]}>
      <Track size={size} segments={track} />
      {tile}
    </View>
  )
}

const AnimatedPath = Animated.createAnimatedComponent(Path)

/**
 * Every quarter on the control fill, a finished one drawn over it clockwise in the action color, a
 * running one pulsing in it, and a held one in the warn or the bad color.
 */
function Track({ size, segments }: { size: number; segments: NonNullable<BrandTileProps["track"]> }) {
  const { color } = usePalette()
  const still = useReduceMotion()
  const pulse = usePulse(!still && segments.includes("now"))
  const outer = size + 2 * OUTSET
  const inner = outer - STROKE
  const edge = STROKE / 2
  const middle = outer / 2
  const corner = (radius[8] / SIDE) * size + GAP + STROKE / 2
  // The top-right quarter, from the top's middle round the corner to the right side's middle. The
  // others are it turned about the middle.
  const d =
    `M${middle + SPACING / 2} ${edge}H${edge + inner - corner}` +
    `A${corner} ${corner} 0 0 1 ${edge + inner} ${edge + corner}V${middle - SPACING / 2}`
  const length = 2 * (inner / 2 - corner - SPACING / 2) + (Math.PI * corner) / 2
  const quarter = (i: number) =>
    ({
      d,
      fill: "none",
      strokeWidth: STROKE,
      strokeLinecap: "round",
      rotation: 90 * i,
      originX: middle,
      originY: middle,
    }) as const
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width={outer} height={outer}>
        {segments.map((segment, i) => (
          <Path
            key={i}
            {...quarter(i)}
            stroke={segment === "warn" ? color.warn : segment === "bad" ? color.bad : color.control}
          />
        ))}
        {segments.map(
          (segment, i) =>
            segment === "done" && (
              <Drawn key={i} {...quarter(i)} stroke={color.action} length={length} still={still} />
            ),
        )}
      </Svg>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: pulse }]}>
        <Svg width={outer} height={outer}>
          {segments.map(
            (segment, i) =>
              segment === "now" && <Path key={i} {...quarter(i)} stroke={color.action} />,
          )}
        </Svg>
      </Animated.View>
    </View>
  )
}

/** A finished quarter, drawn from its start to its end as it finishes. */
function Drawn({
  length,
  still,
  ...path
}: ComponentProps<typeof Path> & { length: number; still: boolean }) {
  const hidden = useRef(new Animated.Value(still ? 0 : length)).current
  useEffect(() => {
    const draw = Animated.timing(hidden, {
      toValue: 0,
      duration: 450,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    })
    draw.start()
    return () => draw.stop()
  }, [hidden])
  return <AnimatedPath {...path} strokeDasharray={[length, length]} strokeDashoffset={hidden} />
}

/** A running quarter's opacity, breathing while `running`. */
function usePulse(running: boolean) {
  const opacity = useRef(new Animated.Value(1)).current
  useEffect(() => {
    opacity.setValue(1)
    if (!running) return
    const half = (toValue: number) =>
      Animated.timing(opacity, {
        toValue,
        duration: 700,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      })
    const loop = Animated.loop(Animated.sequence([half(0.35), half(1)]))
    loop.start()
    return () => loop.stop()
  }, [running, opacity])
  return opacity
}

/** The phone asks apps to keep still: nothing pulses, and a finished quarter shows at once. */
function useReduceMotion() {
  const [reduce, setReduce] = useState(false)
  useEffect(() => {
    let live = true
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => live && setReduce(on))
    const changed = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce)
    return () => {
      live = false
      changed.remove()
    }
  }, [])
  return reduce
}

const useStyles = themedStyles(({ color }) => ({
  tile: {
    position: "absolute",
    width: SIDE,
    height: SIDE,
    borderRadius: radius[8],
    overflow: "hidden",
    backgroundColor: color.brandTile,
  },
  art: { position: "absolute", left: -16, top: 26, width: 73, height: 34 },
  text: {
    position: "absolute",
    left: 6,
    fontFamily: type.wordmark.fontFamily,
    fontSize: 10.5,
    lineHeight: 10,
    letterSpacing: -0.25,
    color: color.brandText,
  },
  tracked: { alignItems: "center", justifyContent: "center" },
}))
