import { useEffect, useRef } from "react"
import { Animated, Easing, StyleSheet, View } from "react-native"
import { Icon, space, Text, usePalette, useReduceMotion } from "@obsidion/mobile-ds"
import { copy } from "./ProgressStep.copy"

/** A step done, the one in progress, or one still to come. */
export type StepState = "done" | "now" | "next"

const DOT = 24

/** One step of a rail of steps, such as a deposit's on its way to the wallet. */
export function ProgressStep({
  state,
  title,
  line,
  last,
  spoken,
}: {
  state: StepState
  title: string
  line?: string
  last?: boolean
  /** VoiceOver reads the step as one line that ends with where it stands. */
  spoken?: boolean
}) {
  const { color } = usePalette()
  return (
    <View
      style={styles.step}
      {...(spoken && {
        accessible: true,
        accessibilityLabel: [title, line, copy[state]].filter(Boolean).join(", "),
      })}
    >
      <View style={styles.rail}>
        {state === "done" ? (
          <View style={[styles.dot, { backgroundColor: color.good }]}>
            <Icon name="check" size={14} color={color.canvas} />
          </View>
        ) : (
          <View
            style={[
              styles.dot,
              styles.ring,
              { borderColor: state === "now" ? color.action : color.divider },
            ]}
          >
            {state === "now" && <Pulse />}
          </View>
        )}
        {!last && (
          <View
            style={[
              styles.line,
              { backgroundColor: state === "done" ? color.good : color.divider },
            ]}
          />
        )}
      </View>
      <View style={[styles.stepText, !last && styles.stepGap]}>
        <Text variant="label" tone={state === "next" ? "muted" : "primary"}>
          {title}
        </Text>
        {line && (
          <Text variant="caption" tone="secondary">
            {line}
          </Text>
        )}
      </View>
    </View>
  )
}

/** The dot inside the step in progress, growing and shrinking within its ring. */
function Pulse() {
  const { color } = usePalette()
  const still = useReduceMotion()
  const scale = useRef(new Animated.Value(1)).current
  useEffect(() => {
    if (still) return
    const grow = (toValue: number) =>
      Animated.timing(scale, {
        toValue,
        duration: 700,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      })
    const loop = Animated.loop(Animated.sequence([grow(1.6), grow(1)]))
    loop.start()
    return () => {
      loop.stop()
      scale.setValue(1)
    }
  }, [still, scale])
  return (
    <Animated.View
      style={[styles.pulse, { backgroundColor: color.action, transform: [{ scale }] }]}
    />
  )
}

const styles = StyleSheet.create({
  step: { flexDirection: "row", gap: space[16] },
  rail: { width: DOT, alignItems: "center" },
  dot: {
    width: DOT,
    height: DOT,
    borderRadius: DOT / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  ring: { borderWidth: 2 },
  pulse: { width: 8, height: 8, borderRadius: 4 },
  line: { width: 2, flexGrow: 1, minHeight: space[8] },
  stepText: { flex: 1, gap: space[2], paddingTop: space[2] },
  stepGap: { paddingBottom: space[16] },
})
