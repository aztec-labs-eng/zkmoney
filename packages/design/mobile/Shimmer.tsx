import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react"
import {
  AccessibilityInfo,
  Animated,
  Easing,
  processColor,
  View,
  type DimensionValue,
  type HostInstance,
  type StyleProp,
  type ViewStyle,
} from "react-native"
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg"
import { lightPath, sweepThenRest } from "./sweep"
import { easing, motion, radius, skeleton } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/** Where a Shimmer's light is, for the blocks inside it. Null while the light is still. */
const Sweep = createContext<{
  host: RefObject<HostInstance | null>
  width: number
  translateX: Animated.AnimatedInterpolation<number>
} | null>(null)

const pace = sweepThenRest(
  Easing.bezier(...easing.shimmer),
  motion.shimmerSweep,
  motion.shimmerRest,
)

export interface ShimmerProps {
  /** false shows the blocks without the light. Default true. */
  active?: boolean
  style?: StyleProp<ViewStyle>
  children: ReactNode
}

/**
 * The web design system's `Shimmer`: while active, one soft light sweeps across every `SkeletonBlock`
 * inside it, and only across the blocks. With Reduce Motion on, the blocks hold still.
 */
export function Shimmer({ active = true, style, children }: ShimmerProps) {
  const host = useRef<HostInstance>(null)
  const [width, setWidth] = useState(0)
  const progress = useRef(new Animated.Value(0)).current
  const still = useReduceMotion()
  const moving = active && !still && width > 0
  useEffect(() => {
    if (!moving) return
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: motion.shimmerSweep + motion.shimmerRest,
        easing: pace,
        useNativeDriver: true,
      }),
    )
    loop.start()
    return () => {
      loop.stop()
      progress.setValue(0)
    }
  }, [moving, progress])
  const sweep = useMemo(() => {
    if (!moving) return null
    const path = lightPath(width, skeleton.light)
    return {
      host,
      width: path.width,
      translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [path.from, path.to] }),
    }
  }, [moving, width, progress])
  return (
    <View ref={host} style={style} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <Sweep.Provider value={sweep}>{children}</Sweep.Provider>
    </View>
  )
}

export interface SkeletonBlockProps {
  width: DimensionValue
  height: number
  /** Default `radius[8]`. */
  radius?: number
}

/**
 * The web design system's `SkeletonBlock`: a placeholder sized like the value it stands in for. Put it
 * inside a `Shimmer`, whose light crosses it.
 */
export function SkeletonBlock({ width, height, radius: round = radius[8] }: SkeletonBlockProps) {
  const styles = useStyles()
  const sweep = useContext(Sweep)
  const self = useRef<HostInstance>(null)
  const [left, setLeft] = useState<number>()
  const place = useCallback(() => {
    const host = sweep?.host.current
    if (host && self.current) self.current.measureLayout(host, (x) => setLeft(x))
  }, [sweep])
  useEffect(place, [place])
  return (
    <View
      ref={self}
      onLayout={place}
      style={[styles.block, { width, height, borderRadius: round }]}
    >
      {sweep && left !== undefined && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.light,
            { left: -left, width: sweep.width, transform: [{ translateX: sweep.translateX }] },
          ]}
        >
          <Light />
        </Animated.View>
      )}
    </View>
  )
}

/** The light: clear at its sides, `color.shimmer` at its middle. */
function Light() {
  const { color } = usePalette()
  return (
    <Svg width="100%" height="100%">
      <Defs>
        <LinearGradient id="light" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={color.shimmer} stopOpacity={0} />
          <Stop offset="0.5" stopColor={color.shimmer} stopOpacity={alpha(color.shimmer)} />
          <Stop offset="1" stopColor={color.shimmer} stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#light)" />
    </Svg>
  )
}

/** A color's alpha. react-native-svg drops a stop color's own alpha for `stopOpacity`. */
function alpha(color: string) {
  const value = processColor(color)
  return typeof value === "number" ? (value >>> 24) / 255 : 1
}

/** Whether the phone asks for less motion: true until it answers, so no light starts only to stop. */
function useReduceMotion() {
  const [reduce, setReduce] = useState(true)
  useEffect(() => {
    let current = true
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => {
      if (current) setReduce(on)
    })
    const change = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce)
    return () => {
      current = false
      change.remove()
    }
  }, [])
  return reduce
}

const useStyles = themedStyles(({ color }) => ({
  block: { overflow: "hidden", backgroundColor: color.control },
  light: { position: "absolute", top: 0, bottom: 0 },
}))
