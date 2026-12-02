// The payment's Live Activity on iOS: in the Dynamic Island and on the Lock Screen while it runs
// and the person is away from the app (docs/mobile/README.md, "Leaving the app"). expo-widgets runs
// the layout in the widget extension's own runtime, so it reads nothing but its props.
import {
  Capsule,
  Circle,
  HStack,
  Image,
  ProgressView,
  Spacer,
  Text,
  VStack,
  ZStack,
} from "@expo/ui/swift-ui"
import {
  activityBackgroundTint,
  background,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  monospacedDigit,
  offset,
  opacity,
  padding,
  progressViewStyle,
  tint,
} from "@expo/ui/swift-ui/modifiers"
import { createLiveActivity, type LiveActivityEnvironment } from "expo-widgets"

export interface PaymentActivityProps {
  /** The work, which for a send names its amount and payee: "Sending $25.00 to @leo". */
  title: string
  /** The step as the pay sheet says it, or how the payment ended. */
  step: string
  /** What the activity says once the app stopped telling it, as when iOS suspended the app. */
  stale: string
  done: number
  total: number
  outcome?: "sent" | "failed"
  /** When the payment began, in ms since the epoch: the activity counts up from it by itself. */
  since: number
}

const PaymentActivity = (props: PaymentActivityProps, environment: LiveActivityEnvironment) => {
  "widget"
  const blue = "#2E6DFE"
  const purple = "#9907FF"
  const green = "#56E79D"
  const pink = "#FE708B"
  const amber = "#F5A524"
  const ink = "#FDFDFD"
  const soft = "#BFC2D7"
  const stale = !props.outcome && environment.isStale === true
  const accent =
    props.outcome === "sent" ? green : props.outcome === "failed" ? pink : stale ? amber : blue
  const badge =
    props.outcome === "sent"
      ? "checkmark.circle.fill"
      : props.outcome === "failed"
      ? "xmark.circle.fill"
      : stale
      ? "exclamationmark.circle.fill"
      : undefined
  const progress = props.outcome === "sent" ? 1 : Math.min((props.done + 0.5) / props.total, 1)
  const step = stale ? props.stale : props.step
  const mark = (size: number) => (
    <ZStack>
      <Circle
        modifiers={[
          foregroundStyle({
            type: "linearGradient",
            colors: [blue, purple],
            startPoint: { x: 0, y: 1 },
            endPoint: { x: 1, y: 0 },
          }),
          frame({ width: size, height: size }),
        ]}
      />
      <Text
        modifiers={[
          font({ size: Math.round(size * 0.42), weight: "semibold", design: "rounded" }),
          foregroundStyle(ink),
          offset({ x: Math.round(size * 0.02), y: -Math.round(size * 0.03) }),
        ]}
      >
        zk.
      </Text>
    </ZStack>
  )
  const ring = (size: number) =>
    badge ? (
      <Image systemName={badge} size={size} color={accent} />
    ) : (
      <ProgressView
        value={progress}
        modifiers={[
          progressViewStyle("circular"),
          tint(accent),
          frame({ width: size, height: size }),
        ]}
      />
    )
  const segments = (height: number) => (
    <HStack spacing={5}>
      {Array.from({ length: props.total }, (_, i) => {
        const filled = props.outcome === "sent" || i < props.done
        const current = !props.outcome && i === props.done
        return (
          <Capsule
            key={i}
            modifiers={[
              foregroundStyle(filled || current ? accent : "#FFFFFF"),
              opacity(filled ? 1 : current ? 0.5 : 0.14),
              frame({ height }),
            ]}
          />
        )
      })}
    </HStack>
  )
  const timer = (size: number) => (
    <Text
      date={new Date(props.since)}
      dateStyle="timer"
      modifiers={[
        font({ size, weight: "medium" }),
        monospacedDigit(),
        foregroundStyle(soft),
        frame({ width: 48, alignment: "trailing" }),
      ]}
    />
  )
  const words = (titleSize: number, stepSize: number) => (
    <VStack alignment="leading" spacing={2}>
      <Text
        modifiers={[
          font({ size: titleSize, weight: "semibold" }),
          foregroundStyle(ink),
          lineLimit(1),
        ]}
      >
        {props.title}
      </Text>
      <Text
        modifiers={[
          font({ size: stepSize, weight: "medium" }),
          foregroundStyle(badge ? accent : soft),
          lineLimit(1),
        ]}
      >
        {step}
      </Text>
    </VStack>
  )
  const glow = (color: string, x: number) =>
    background({
      type: "radialGradient",
      colors: [color, "#00000000"],
      center: { x, y: 1.2 },
      startRadius: 0,
      endRadius: 200,
    })
  return {
    banner: (
      <VStack
        alignment="leading"
        spacing={14}
        modifiers={[
          padding({ all: 16 }),
          glow("#9907FF66", 1),
          glow("#2E6DFE66", 0),
          activityBackgroundTint("#000000"),
        ]}
      >
        <HStack spacing={12}>
          {mark(42)}
          {words(16, 14)}
          <Spacer />
          {badge ? ring(26) : timer(15)}
        </HStack>
        {segments(5)}
      </VStack>
    ),
    compactLeading: mark(24),
    compactTrailing: ring(22),
    minimal: ring(22),
    expandedLeading: <VStack modifiers={[padding({ leading: 6, top: 6 })]}>{mark(44)}</VStack>,
    expandedTrailing: (
      <VStack modifiers={[padding({ trailing: 6, top: 6 })]}>{badge ? ring(26) : timer(15)}</VStack>
    ),
    expandedCenter: <VStack modifiers={[padding({ top: 6 })]}>{words(15, 13)}</VStack>,
    expandedBottom: (
      <VStack modifiers={[padding({ horizontal: 8, top: 12, bottom: 4 })]}>{segments(6)}</VStack>
    ),
  }
}

export default createLiveActivity("PaymentActivity", PaymentActivity)
