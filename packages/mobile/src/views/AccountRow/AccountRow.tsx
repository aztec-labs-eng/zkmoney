import { useEffect, useRef } from "react"
import { Animated, PanResponder, Pressable, View } from "react-native"
import {
  Avatar,
  GradientSpinner,
  ListRow,
  opacity,
  radius,
  size,
  space,
  Text,
  themedStyles,
  useReduceMotion,
} from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import { copy } from "./AccountRow.copy"

/** How far the row slides to show Remove, and how far a swipe goes before it stays open. */
const REMOVE_WIDTH = 96
const OPENS_AT = REMOVE_WIDTH / 2
/** A move this far across, and more across than down, is a swipe and not the welcome's scroll. */
const SWIPE_SLOP = 8
/** A tap the platform reports as a swipe lets go is the swipe's, and opens nothing. */
const SWIPE_TAP_MS = 400

interface Props {
  tag: string
  /** Remove shows. The welcome keeps one row open at a time. */
  open: boolean
  /** The app asks for this account's passkey, or Face ID for it: a spinner holds the avatar's place. */
  busy?: boolean
  onOpen(): void
  /** The person swiped Remove into view, or out of it. */
  onSwipe(open: boolean): void
  onRemove(): void
}

/**
 * An account the phone remembers, on the welcome's Choose an account: a tap opens it, and a swipe to
 * the left slides Remove in at its end. VoiceOver and TalkBack offer Remove as the row's action.
 */
export function AccountRow({ tag, open, busy, onOpen, onSwipe, onRemove }: Props) {
  const styles = useStyles()
  const reduce = useReduceMotion()
  const x = useRef(new Animated.Value(0)).current
  const shown = useRef(open)
  const still = useRef(reduce)
  still.current = reduce
  const settle = (to: boolean) => {
    shown.current = to
    const toValue = to ? -REMOVE_WIDTH : 0
    if (still.current) x.setValue(toValue)
    else Animated.spring(x, { toValue, useNativeDriver: true, bounciness: 0 }).start()
  }
  useEffect(() => {
    if (open !== shown.current) settle(open)
  })
  const onSwipeRef = useRef(onSwipe)
  onSwipeRef.current = onSwipe
  /** When the last swipe let go. */
  const swipedAt = useRef(0)
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, { dx, dy }) =>
        Math.abs(dx) > SWIPE_SLOP && Math.abs(dx) > Math.abs(dy),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, { dx }) => {
        const from = shown.current ? -REMOVE_WIDTH : 0
        x.setValue(Math.min(0, Math.max(-REMOVE_WIDTH, from + dx)))
      },
      onPanResponderRelease: (_, { dx }) => {
        const from = shown.current ? -REMOVE_WIDTH : 0
        const to = from + dx < -OPENS_AT
        swipedAt.current = Date.now()
        settle(to)
        onSwipeRef.current(to)
      },
      onPanResponderTerminate: () => {
        swipedAt.current = Date.now()
        settle(shown.current)
      },
    }),
  ).current
  const name = fill(copy.tag, { tag })
  // Remove slides in from the row's end over its chevron, so the row keeps showing whose it is.
  const slide = Animated.add(x, REMOVE_WIDTH)
  return (
    <View style={styles.frame} {...pan.panHandlers}>
      <ListRow
        size="large"
        leading={busy ? <GradientSpinner size={size.avatar} /> : <Avatar name={tag} />}
        title={name}
        onPress={() => {
          if (Date.now() - swipedAt.current < SWIPE_TAP_MS) return
          if (open) onSwipe(false)
          else onOpen()
        }}
        accessibilityActions={[{ name: "remove", label: copy.remove }]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === "remove") onRemove()
        }}
      />
      <Animated.View style={[styles.slot, { transform: [{ translateX: slide }] }]}>
        <Pressable
          style={({ pressed }) => [styles.remove, pressed && styles.pressed]}
          accessibilityElementsHidden={!open}
          importantForAccessibility={open ? "auto" : "no-hide-descendants"}
          accessibilityRole="button"
          accessibilityLabel={`${copy.remove} ${name}`}
          onPress={onRemove}
        >
          <Text variant="label" tone="white">
            {copy.remove}
          </Text>
        </Pressable>
      </Animated.View>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  frame: { borderRadius: radius[12], overflow: "hidden" },
  slot: { position: "absolute", top: 0, right: 0, bottom: 0, width: REMOVE_WIDTH },
  remove: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[8],
    borderRadius: radius[12],
    backgroundColor: color.bad,
  },
  pressed: { opacity: opacity.pressed },
}))
