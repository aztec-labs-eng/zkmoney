// The payment's Live Activity on iOS: in the Dynamic Island and on the Lock Screen while it runs
// and the person is away from the app (docs/mobile/README.md, "Leaving the app"). expo-widgets runs
// the layout in the widget extension's own runtime, so it reads nothing but its props.
import { Capsule, Circle, HStack, Image, Spacer, Text, VStack, ZStack } from "@expo/ui/swift-ui"
import {
  activityBackgroundTint,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  monospacedDigit,
  opacity,
  padding,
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
  const green = "#30D158"
  const red = "#FF453A"
  const amber = "#FFB340"
  const muted = "#9A9AA6"
  const stale = !props.outcome && environment.isStale === true
  const accent =
    props.outcome === "sent" ? green : props.outcome === "failed" ? red : stale ? amber : blue
  const icon =
    props.outcome === "sent"
      ? "checkmark.circle.fill"
      : props.outcome === "failed"
        ? "xmark.circle.fill"
        : stale
          ? "exclamationmark.circle.fill"
          : ((
              ["hourglass", "person.badge.key.fill", "lock.shield.fill", "paperplane.fill"] as const
            )[props.done] ?? "lock.shield.fill")
  const step = stale ? props.stale : props.step
  const mark = (size: number) => (
    <ZStack>
      <Circle
        modifiers={[
          foregroundStyle({
            type: "linearGradient",
            colors: [blue, purple],
            startPoint: { x: 0, y: 0 },
            endPoint: { x: 1, y: 1 },
          }),
          frame({ width: size, height: size }),
        ]}
      />
      <Text
        modifiers={[
          font({ size: Math.round(size * 0.4), weight: "heavy", design: "rounded" }),
          foregroundStyle("#FFFFFF"),
        ]}
      >
        zk
      </Text>
    </ZStack>
  )
  const segments = (height: number) => (
    <HStack spacing={4}>
      {Array.from({ length: props.total }, (_, i) => {
        const filled = props.outcome === "sent" || i < props.done
        const current = !props.outcome && i === props.done
        return (
          <Capsule
            key={i}
            modifiers={[
              foregroundStyle(filled || current ? accent : "#FFFFFF"),
              opacity(filled ? 1 : current ? 0.45 : 0.16),
              frame({ height }),
            ]}
          />
        )
      })}
    </HStack>
  )
  const trailing = (size: number) =>
    props.outcome || stale ? (
      <Image systemName={icon} size={size} color={accent} />
    ) : (
      <Text
        date={new Date(props.since)}
        dateStyle="timer"
        modifiers={[
          font({ size: Math.round(size * 0.62), weight: "semibold" }),
          monospacedDigit(),
          foregroundStyle(muted),
          frame({ width: 52, alignment: "trailing" }),
        ]}
      />
    )
  return {
    banner: (
      <VStack
        alignment="leading"
        spacing={14}
        modifiers={[padding({ all: 16 }), activityBackgroundTint("#141418")]}
      >
        <HStack spacing={12}>
          {mark(40)}
          <VStack alignment="leading" spacing={3}>
            <Text
              modifiers={[
                font({ size: 16, weight: "semibold" }),
                foregroundStyle("#FFFFFF"),
                lineLimit(1),
              ]}
            >
              {props.title}
            </Text>
            <Text
              modifiers={[
                font({ size: 14, weight: "medium" }),
                foregroundStyle(props.outcome || stale ? accent : muted),
                lineLimit(1),
              ]}
            >
              {step}
            </Text>
          </VStack>
          <Spacer />
          {trailing(24)}
        </HStack>
        {segments(5)}
      </VStack>
    ),
    compactLeading: mark(22),
    compactTrailing: <Image systemName={icon} size={15} color={accent} />,
    minimal: <Image systemName={icon} size={15} color={accent} />,
    expandedLeading: <VStack modifiers={[padding({ leading: 4, top: 4 })]}>{mark(44)}</VStack>,
    expandedTrailing: (
      <VStack modifiers={[padding({ trailing: 4, top: 4 })]}>{trailing(24)}</VStack>
    ),
    expandedCenter: (
      <VStack alignment="leading" spacing={3} modifiers={[padding({ top: 4 })]}>
        <Text
          modifiers={[
            font({ size: 15, weight: "semibold" }),
            foregroundStyle("#FFFFFF"),
            lineLimit(1),
          ]}
        >
          {props.title}
        </Text>
        <Text
          modifiers={[
            font({ size: 13, weight: "medium" }),
            foregroundStyle(props.outcome || stale ? accent : muted),
            lineLimit(1),
          ]}
        >
          {step}
        </Text>
      </VStack>
    ),
    expandedBottom: (
      <VStack modifiers={[padding({ horizontal: 8, top: 10 })]}>{segments(6)}</VStack>
    ),
  }
}

export default createLiveActivity("PaymentActivity", PaymentActivity)
