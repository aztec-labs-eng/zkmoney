import { useEffect, useMemo, useRef, type ReactNode } from "react"
import { Animated, PanResponder, Pressable, StyleSheet, View } from "react-native"
import { Disc } from "./Disc"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { GradientSpinner } from "./Spinner"
import { swipeDismisses } from "./swipeDismiss"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

interface Dismiss {
  /** The word under the swipe, and VoiceOver's name for the action. */
  label: string
  action(): void
}

export interface NotificationRowProps {
  title: string
  description: string
  /** Such as "09 November, 15:39". */
  timestamp: string
  /** The disc before the title, or `pending` for a spinner while its work runs. */
  mark: { icon: IconName; tone: "brand" | "bad" } | "pending"
  /** For an entry not yet seen, the word VoiceOver reads; a dot follows the time. */
  unread?: string
  onPress?(): void
  /** Swiping the row to the left clears it. */
  dismiss?: Dismiss
}

/** An entry of the notifications list, on its own tile: what happened, and when. */
export function NotificationRow({
  title,
  description,
  timestamp,
  mark,
  unread,
  onPress,
  dismiss,
}: NotificationRowProps) {
  const styles = useStyles()
  const body = (
    <>
      {mark === "pending" ? (
        <GradientSpinner size={size.notificationMark} />
      ) : (
        <Disc icon={mark.icon} tone={mark.tone} size={size.notificationMark} />
      )}
      <View style={styles.text}>
        <Text variant="bodyMed" numberOfLines={1}>
          {title}
        </Text>
        <Text variant="fine" tone="secondary" numberOfLines={2}>
          {description}
        </Text>
      </View>
      <View style={styles.when}>
        <Text variant="micro" tone="secondary" maxFontSizeMultiplier={1.3}>
          {timestamp}
        </Text>
        {unread && <View style={styles.dot} />}
      </View>
    </>
  )
  const a11y = {
    accessibilityLabel: [unread, title, description, timestamp].filter(Boolean).join(", "),
    accessibilityActions: dismiss && [{ name: "dismiss", label: dismiss.label }],
    onAccessibilityAction: dismiss && (() => dismiss.action()),
  }
  const tile = onPress ? (
    <Pressable
      accessibilityRole="button"
      {...a11y}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && pressable.pressed]}
    >
      {body}
    </Pressable>
  ) : (
    <View style={styles.row} accessible {...a11y}>
      {body}
    </View>
  )
  return dismiss ? <SwipeToDismiss {...dismiss}>{tile}</SwipeToDismiss> : tile
}

function SwipeToDismiss({ label, action, children }: Dismiss & { children: ReactNode }) {
  const styles = useStyles()
  const { color } = usePalette()
  const x = useRef(new Animated.Value(0)).current
  const width = useRef(0)
  const latest = useRef(action)
  const back = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => {
    latest.current = action
  })
  useEffect(() => () => clearTimeout(back.current), [])
  const pan = useMemo(() => {
    const slide = (toValue: number) =>
      Animated.timing(x, { toValue, duration: 180, useNativeDriver: true })
    const settle = (dx: number, vx: number) => {
      const leaves = swipeDismisses(dx, vx, width.current)
      slide(leaves ? -width.current : 0).start(({ finished }) => {
        if (!finished || !leaves) return
        latest.current()
        // ponytail: clearing reports no failure, so a row the list still holds comes back.
        // A list slower than this shows the row again before it goes.
        back.current = setTimeout(() => slide(0).start(), 2000)
      })
    }
    return PanResponder.create({
      onPanResponderGrant: () => clearTimeout(back.current),
      onMoveShouldSetPanResponder: (_, g) => g.dx < -8 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
      onPanResponderMove: (_, g) => x.setValue(Math.min(0, g.dx)),
      onPanResponderRelease: (_, g) => settle(g.dx, g.vx),
      onPanResponderTerminate: () => settle(0, 0),
      onPanResponderTerminationRequest: () => false,
    })
  }, [x])
  // The tile's fill may let what is behind it through, so the action shows only once it moves.
  const shown = x.interpolate({ inputRange: [-24, 0], outputRange: [1, 0], extrapolate: "clamp" })
  return (
    <View onLayout={(e) => (width.current = e.nativeEvent.layout.width)}>
      <Animated.View
        style={[StyleSheet.absoluteFill, styles.behind, { opacity: shown }]}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        <Text variant="fine" tone="bad">
          {label}
        </Text>
        <Icon name="trash" size={size.rowActionIcon} color={color.bad} />
      </Animated.View>
      <Animated.View style={{ transform: [{ translateX: x }] }} {...pan.panHandlers}>
        {children}
      </Animated.View>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[12],
    padding: space[12],
    borderRadius: radius[16],
    backgroundColor: color.tile,
  },
  text: { flex: 1, minWidth: 0, gap: space[2] },
  when: { flexDirection: "row", alignItems: "center", gap: space[8] },
  dot: {
    width: size.dot,
    height: size.dot,
    borderRadius: radius.full,
    backgroundColor: color.good,
  },
  behind: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space[8],
    paddingHorizontal: space[16],
    borderRadius: radius[16],
    backgroundColor: color.danger,
  },
}))
