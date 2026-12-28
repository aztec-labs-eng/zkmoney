import { useEffect, useRef, useState } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import Animated, {
  ReduceMotion,
  runOnJS,
  runOnUI,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated"
import { GlassLens, liquidGlass } from "./Glass"
import { haptic } from "./haptics"
import { pressable } from "./pressable"
import { useReduceMotion, useReduceTransparency } from "./reduceMotion"
import { onTrack, PILL_SPRING, pillUnder, segmentAt } from "./segments"
import { SidewaysDrag } from "./SidewaysDrag"
import { Text, type TextTone } from "./Text"
import { motion, radius, size, space } from "./tokens"
import { themedStyles } from "./theme"

export interface SegmentedControlProps<K extends string> {
  /** Names the group to TalkBack. VoiceOver reads the segments alone. */
  label: string
  items: readonly { key: K; label: string }[]
  /** The key of one of `items`. */
  value: K
  /** A tap picked a segment, or a drag ended on it. A drag says nothing of the ones it crosses. */
  onChange(key: NoInfer<K>): void
}

/**
 * One choice of a few short ones, such as an amount of ETH, on a track they share equally: the one
 * picked sits on a pill of the action gradient. The pill slides to a tap and follows a sideways drag,
 * which picks the segment the finger lifts from. From iOS 26 it turns into a lens of Liquid Glass
 * while a finger is down. With Reduce Motion it goes from segment to segment at once, with no lens,
 * and with Reduce Transparency it slides without the lens.
 */
export function SegmentedControl<K extends string>({
  label,
  items,
  value,
  onChange,
}: SegmentedControlProps<K>) {
  const styles = useStyles()
  const reduceMotion = useReduceMotion()
  const reduceTransparency = useReduceTransparency()
  const lens = liquidGlass && !reduceMotion && !reduceTransparency
  const count = items.length
  const at = items.findIndex((item) => item.key === value)
  /** Where the pill goes, in segments from the first: a segment, or under the finger that drags it. */
  const to = useSharedValue(at)
  /** How far it still is from there, which a spring takes to 0. */
  const lag = useSharedValue(0)
  /** The segment under the finger that drags, or -1 with no drag. */
  const over = useSharedValue(-1)
  /** The segments' shared width, inside the track: 0 until it is laid out. */
  const [width, setWidth] = useState(0)
  const [held, setHeld] = useState(false)
  const lifted = lens && held
  /** How far the pill has turned into the lens, from 0 to 1. */
  const lift = useDerivedValue(() =>
    withTiming(lifted ? 1 : 0, { duration: motion.lensForm, reduceMotion: ReduceMotion.Never }),
  )
  const [drags, setDrags] = useState(0)
  /** Slides the pill to `target`, leaving where it stands at `velocity` segments a second. */
  const slide = (target: number, velocity: number) => {
    "worklet"
    const from = to.value + lag.value
    to.value = target
    lag.value = reduceMotion ? 0 : from - target
    if (lag.value === 0) return
    lag.value = withSpring(0, { ...PILL_SPRING, velocity, reduceMotion: ReduceMotion.Never })
  }
  // `drags` brings the pill back from a drag that iOS or Android ended, or a pick the parent refused.
  useEffect(() => {
    runOnUI(() => {
      "worklet"
      if (over.value < 0 && to.value !== at) slide(at, 0)
    })()
  }, [at, drags])
  /** When the last drag ended, or `Infinity` while one goes on. */
  const draggedAt = useRef(-Infinity)
  const markDrag = () => {
    draggedAt.current = Infinity
  }
  const settle = (index: number) => {
    draggedAt.current = Date.now()
    const item = items[index]
    if (item) onChange(item.key)
    setDrags((n) => n + 1)
  }
  /** Where a finger at `x` takes the pill, with a haptic as it crosses onto another segment. */
  const follow = (x: number) => {
    "worklet"
    const under = pillUnder(x - TRACK_PADDING, width, count)
    const segment = segmentAt(under)
    if (segment !== over.value) {
      over.value = segment
      runOnJS(haptic)("crossed")
    }
    return reduceMotion ? segment : under
  }
  const onStart = (x: number) => {
    "worklet"
    over.value = at
    runOnJS(markDrag)()
    slide(follow(x), 0)
  }
  const onMove = (x: number) => {
    "worklet"
    to.value = follow(x)
  }
  const onEnd = (velocity: number | undefined) => {
    "worklet"
    if (velocity !== undefined) slide(over.value, (velocity * count) / width)
    runOnJS(settle)(velocity === undefined ? -1 : over.value)
    over.value = -1
  }
  // A flick's spring, or fewer segments than before, would take the pill off the track.
  const stands = useDerivedValue(() => onTrack(to.value + lag.value, count))
  const slid = useAnimatedStyle(() => ({
    opacity: 1 - lift.value,
    transform: [{ translateX: `${stands.value * 100}%` }],
  }))
  const inPlace = useAnimatedStyle(() => ({
    transform: [{ translateX: `${(stands.value * -100) / count}%` }],
  }))
  const rimmed = useAnimatedStyle(() => ({ opacity: lift.value }))
  const lensed = useAnimatedStyle(() => ({
    transform: [
      { translateX: `${stands.value * 100}%` },
      { scale: LENS_FROM + (1 - LENS_FROM) * lift.value },
    ],
  }))
  const share = { width: `${100 / count}%` } as const
  return (
    <SidewaysDrag
      enabled={count > 1 && width > 0}
      onHold={setHeld}
      onStart={onStart}
      onMove={onMove}
      onEnd={onEnd}
    >
      <View style={styles.track} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {/* Under the labels, which its glass would blur. */}
        {lens && (
          <View style={styles.rail} pointerEvents="none">
            <Animated.View style={[styles.fill, share, lensed]}>
              <GlassLens lifted={lifted} style={styles.lens} />
              <Animated.View style={[styles.lens, styles.lensRim, rimmed]} />
            </Animated.View>
          </View>
        )}
        {items.map((item, index) => (
          <Pressable
            key={item.key}
            accessibilityRole="radio"
            accessibilityState={{ checked: index === at }}
            hitSlop={{ top: TRACK_PADDING, bottom: TRACK_PADDING }}
            onPress={() => {
              if (Date.now() - draggedAt.current > SAME_TOUCH) onChange(item.key)
            }}
            style={({ pressed }) => [styles.segment, pressed && !lens && pressable.pressed]}
          >
            <SegmentLabel>{item.label}</SegmentLabel>
          </Pressable>
        ))}
        <View
          style={styles.rail}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        >
          <Animated.View style={[styles.fill, share, styles.pill, slid]}>
            <Animated.View
              style={[styles.fill, styles.labels, { width: `${100 * count}%` }, inPlace]}
            >
              {items.map((item) => (
                <View key={item.key} style={styles.segment}>
                  <SegmentLabel tone="white">{item.label}</SegmentLabel>
                </View>
              ))}
            </Animated.View>
          </Animated.View>
        </View>
      </View>
    </SidewaysDrag>
  )
}

/** A segment's words, drawn on the track and, in white, on the pill, which shows them as it passes. */
function SegmentLabel({ tone, children }: { tone?: TextTone; children: string }) {
  return (
    <Text variant="nav" tone={tone} numberOfLines={1} maxFontSizeMultiplier={1.3}>
      {children}
    </Text>
  )
}

const TRACK_PADDING = space[4]
/** How far past the pill's edge the lens reaches, in points, and the size it forms from. */
const LENS_REACH = 6
const LENS_FROM = 0.85
/**
 * How soon after a drag, in milliseconds, a press is that drag's own finger lifting and picks
 * nothing: in a sheet, iOS keeps the press of the segment it began on alive through the drag.
 */
const SAME_TOUCH = 100

const useStyles = themedStyles(({ color, gradient, shadow }) => ({
  track: {
    // Android mirrors the page in a right-to-left language, but not a transform or a finger's place.
    direction: "ltr",
    flexDirection: "row",
    padding: TRACK_PADDING,
    borderRadius: radius.full,
    backgroundColor: color.tile,
  },
  segment: {
    flex: 1,
    minHeight: size.segment,
    paddingHorizontal: space[4],
    alignItems: "center",
    justifyContent: "center",
  },
  rail: { position: "absolute", inset: TRACK_PADDING },
  fill: { flex: 1 },
  pill: {
    overflow: "hidden",
    borderRadius: radius.full,
    backgroundColor: color.action,
    backgroundImage: gradient.brand,
  },
  labels: { flexDirection: "row" },
  lens: { position: "absolute", inset: -LENS_REACH, borderRadius: radius.full },
  lensRim: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lensRim,
    boxShadow: shadow.dock,
  },
}))
