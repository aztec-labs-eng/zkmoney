import { useEffect, useRef, useState } from "react"
import { Animated, Easing, LayoutAnimation, View } from "react-native"
import { Icon } from "./Icon"
import { GradientSpinner } from "./Spinner"
import { copy } from "./StepList.copy"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/** `now` runs, and more than one step can run at once. `warn` is held up, such as by the network. */
export type StepState = "done" | "now" | "next" | "warn"

export interface Step {
  /** Names the step, so its row keeps its place while its words change. */
  id: string
  label: string
  state: StepState
  /** A line under the label: why the step waits, or what it does. */
  detail?: string
  /** A few words at the label's end, such as how long the step has run. */
  aside?: string
}

export interface StepListProps {
  steps: readonly Step[]
}

/** How long a row takes to grow or lose its line, and a mark to change. */
const CHANGE_MS = 220

/**
 * A vertical checklist of what runs: done steps ticked, running ones spinning, held-up ones in the
 * warn color, the rest grayed. A row grows a line when it explains itself.
 */
export function StepList({ steps }: StepListProps) {
  const styles = useStyles()
  const shape = steps.map(({ id, detail }) => `${id}${detail ? "+" : ""}`).join()
  const [laidOut, setLaidOut] = useState(shape)
  if (laidOut !== shape) {
    LayoutAnimation.configureNext(LayoutAnimation.create(CHANGE_MS, "easeInEaseOut", "opacity"))
    setLaidOut(shape)
  }
  return (
    <View accessibilityRole="list">
      {steps.map((step, i) => (
        <View
          key={step.id}
          style={styles.step}
          accessible
          accessibilityLabel={[step.label, copy[step.state], step.aside, step.detail]
            .filter(Boolean)
            .join(", ")}
          accessibilityState={{ busy: step.state === "now" || step.state === "warn" }}
        >
          <View style={styles.rail}>
            <Mark key={step.state} state={step.state} />
            {i < steps.length - 1 && <View style={styles.line} />}
          </View>
          <View style={styles.words}>
            <View style={styles.head}>
              <Text
                variant={step.state === "now" || step.state === "warn" ? "bodyBold" : "body"}
                tone={step.state === "next" ? "secondary" : "primary"}
                style={styles.label}
              >
                {step.label}
              </Text>
              {step.aside && (
                <Text variant="caption" tone="secondary">
                  {step.aside}
                </Text>
              )}
            </View>
            {step.detail && (
              <Text variant="caption" tone={step.state === "warn" ? "warn" : "secondary"}>
                {step.detail}
              </Text>
            )}
          </View>
        </View>
      ))}
    </View>
  )
}

/** A step's circle: empty, spinning, held up or ticked. It grows in each time it changes. */
function Mark({ state }: { state: StepState }) {
  const styles = useStyles()
  const { color } = usePalette()
  const grow = useRef(new Animated.Value(0)).current
  useEffect(() => {
    const animation = Animated.timing(grow, {
      toValue: 1,
      duration: CHANGE_MS,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    })
    animation.start()
    return () => animation.stop()
  }, [grow])
  const scale = grow.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] })
  return (
    <Animated.View style={[styles.mark, { opacity: grow, transform: [{ scale }] }]}>
      {state === "now" ? (
        <GradientSpinner size={size.stepMark} />
      ) : (
        <View
          style={[
            styles.circle,
            state === "done" && styles.done,
            state === "warn" && { borderColor: color.warn },
          ]}
        >
          {state === "done" && <Icon name="check" size={size.stepCheck} color={color.canvas} />}
          {state === "warn" && <View style={[styles.dot, { backgroundColor: color.warn }]} />}
        </View>
      )}
    </Animated.View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  step: { flexDirection: "row", gap: space[12] },
  rail: { alignItems: "center", width: size.stepMark },
  mark: {
    width: size.stepMark,
    height: size.stepMark,
    alignItems: "center",
    justifyContent: "center",
  },
  circle: {
    width: size.stepMark,
    height: size.stepMark,
    borderRadius: radius.full,
    borderWidth: 2,
    borderColor: color.control,
    alignItems: "center",
    justifyContent: "center",
  },
  done: { backgroundColor: color.good, borderColor: color.good },
  dot: { width: size.stepDot, height: size.stepDot, borderRadius: radius.full },
  line: {
    width: 2,
    flex: 1,
    minHeight: space[16],
    marginVertical: space[2],
    backgroundColor: color.control,
  },
  words: { flex: 1, gap: space[2], paddingTop: 1, paddingBottom: space[16] },
  head: { flexDirection: "row", alignItems: "center", gap: space[8] },
  label: { flex: 1 },
}))
