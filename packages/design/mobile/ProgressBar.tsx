import { useEffect, useRef, useState } from "react"
import { Animated, Easing, View } from "react-native"
import { useReducedMotion } from "./motion"
import { radius, size } from "./tokens"
import { themedStyles } from "./theme"

export interface ProgressBarProps {
  /** How far it has come, from 0 to 1. */
  value: number
  /** `action` while it runs as it should, `warn` for a wait that runs long, `bad` for one that failed. */
  tone?: "action" | "warn" | "bad"
  /**
   * The step it measures has no end in sight: a stripe keeps running along the rest of the track,
   * unless the phone asks for less motion.
   */
  indeterminate?: boolean
  /** What VoiceOver calls it, such as the step it measures. */
  label?: string
}

/** The share of the track the running stripe covers. */
const STRIPE = 0.25

/** A bar across its parent that fills as a wait goes on, or keeps a stripe running while it has no end in sight. */
export function ProgressBar({ value, tone = "action", indeterminate, label }: ProgressBarProps) {
  const styles = useStyles()
  const reduced = useReducedMotion()
  const running = !!indeterminate && !reduced
  const done = Math.min(1, Math.max(0, value))
  const [width, setWidth] = useState(0)
  const fill = useRef(new Animated.Value(done)).current
  const run = useRef(new Animated.Value(0)).current
  useEffect(() => {
    Animated.timing(fill, {
      toValue: done,
      duration: 400,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start()
  }, [fill, done])
  useEffect(() => {
    if (!running) return
    run.setValue(0)
    const loop = Animated.loop(
      Animated.timing(run, {
        toValue: 1,
        duration: 1400,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      }),
    )
    loop.start()
    return () => loop.stop()
  }, [run, running])
  return (
    <View
      style={styles.track}
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={
        indeterminate ? undefined : { min: 0, max: 100, now: Math.round(done * 100) }
      }
      accessibilityState={{ busy: indeterminate }}
    >
      <Animated.View
        style={[
          styles.fill,
          styles[tone],
          { width: fill.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }) },
        ]}
      />
      {running && width > 0 && (
        <Animated.View
          style={[
            styles.fill,
            styles[tone],
            {
              width: width * STRIPE,
              transform: [
                {
                  translateX: run.interpolate({
                    inputRange: [0, 1],
                    outputRange: [width * (done - STRIPE), width],
                  }),
                },
              ],
            },
          ]}
        />
      )}
    </View>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  track: {
    height: size.progressBar,
    borderRadius: radius.full,
    backgroundColor: color.control,
    overflow: "hidden",
  },
  fill: { position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: radius.full },
  action: { backgroundColor: color.action, backgroundImage: gradient.brand },
  warn: { backgroundColor: color.warn },
  bad: { backgroundColor: color.bad },
}))
