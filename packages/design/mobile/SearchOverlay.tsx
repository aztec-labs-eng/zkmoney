import { BlurView } from "expo-blur"
import {
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from "react"
import {
  Keyboard,
  Modal,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type LayoutRectangle,
  type StyleProp,
  type TextInputChangeEvent,
  type TextStyle,
} from "react-native"
import type { SharedValue } from "react-native-reanimated"
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedProps,
  useAnimatedStyle,
  useEvent,
  useSharedValue,
  withTiming,
} from "react-native-reanimated"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Backdrop } from "./Backdrop"
import { Glass, liquidGlass } from "./Glass"
import { Icon } from "./Icon"
import { pressable } from "./pressable"
import { useReduceMotion } from "./reduceMotion"
import { layout, motion, radius, size, space, type } from "./tokens"
import { themedStyles, usePalette, useTheme } from "./theme"
import { usePageSides } from "./usePageSides"

const android = Platform.OS === "android"
const AnimatedBlur = Animated.createAnimatedComponent(BlurView)
const AnimatedInput = Animated.createAnimatedComponent(TextInput)

export interface SearchOverlayProps {
  open: boolean
  value: string
  onChangeText(text: string): void
  /** What VoiceOver calls the field. */
  label: string
  /** What the empty field shows, and all that VoiceOver and TalkBack read of it. */
  placeholder: string
  /**
   * What the empty field shows in turn after `placeholder`, such as what the search takes, as it
   * would be typed. Each rolls up and out as the next rises in, twice through, then the field rests
   * on `placeholder`.
   */
  hints?: readonly string[]
  /** Closes the search: iOS's round button beside the field, Android's back button in it, and the system's back. */
  close: { label: string; onPress(): void }
  /** Empties the field: a cross at its end while it holds text. */
  clear: { label: string; onPress(): void }
  /** The keyboard's Search key. */
  onSubmit?(): void
  /** It has left the screen, once iOS has dismissed it, so a sheet can open without going with it. */
  onClosed?(): void
  /**
   * Where the field grows from as it opens, and shrinks back to as it closes, in the window's
   * coordinates: the `SearchBar` that opened it. On iOS only.
   */
  from?: LayoutRectangle
  /**
   * What the search found, under the field: a ScrollView that clears the keyboard, no taller than
   * what it holds (`flexGrow: 0`), since a tap below it closes the search.
   */
  children: ReactNode
}

/**
 * The search over the whole screen, tab bar included, as a tap on `SearchBar` opens it, with the field
 * focused. On iOS the app stays in view under it, blurred, and the field and its close button are
 * Liquid Glass from iOS 26. On Android it is Material 3's full-screen search: the page's own surface,
 * a back button at the field's start and a hairline under it. On iOS the field grows out of `from`
 * to the full width, the close button grows out of its end and the blur deepens, then the results fade
 * in; closing runs the same way back. On Android it fades in as the field drops into place. All of it
 * happens at once when the phone asks for less motion.
 */
export function SearchOverlay({
  open,
  value,
  onChangeText,
  label,
  placeholder,
  hints = [],
  close,
  clear,
  onSubmit,
  onClosed,
  from,
  children,
}: SearchOverlayProps) {
  const theme = useTheme()
  const reduce = useReduceMotion()
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  const shown = useSharedValue(0)
  const [mounted, setMounted] = useState(open)
  if (open && !mounted) setMounted(true)
  const latest = useRef(onClosed)
  useEffect(() => {
    latest.current = onClosed
  })
  // Whether the Modal is on screen: it opens a moment after it mounts, and motion before that is lost.
  const presented = useRef(false)

  const gone = () => {
    setMounted(false)
    // Android's Modal reports no dismissal, and closing it takes nothing over it along.
    if (android) latest.current?.()
  }
  const move = (to: 0 | 1) => {
    shown.value = withTiming(
      to,
      {
        duration: reduce ? 0 : motion.search,
        easing: to ? Easing.out(Easing.cubic) : Easing.inOut(Easing.cubic),
      },
      (finished) => {
        if (finished && !to) runOnJS(gone)()
      },
    )
  }
  // Focusing the field brings the keyboard up, which holds iOS's UI thread for a few frames, the
  // first time most, and motion started before it skips ahead. So on iOS it starts with the
  // keyboard's own, or after a moment without one, as with a hardware keyboard.
  const pending = useRef<() => void>(undefined)
  const rise = () => {
    input.current?.focus()
    if (android) return move(1)
    pending.current?.()
    const sub = Keyboard.addListener("keyboardWillShow", () => start())
    const timer = setTimeout(() => start(), motion.search)
    const stop = () => {
      sub.remove()
      clearTimeout(timer)
      pending.current = undefined
    }
    const start = () => {
      stop()
      move(1)
    }
    pending.current = stop
  }
  useEffect(() => {
    if (!mounted) {
      presented.current = false
      return
    }
    if (open && presented.current) rise()
    if (open) return
    pending.current?.()
    move(0)
  }, [open, mounted])
  useEffect(() => () => pending.current?.(), [])

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onShow={() => {
        presented.current = true
        // Android opens the Modal's window with light status bar icons, whatever the app shows.
        if (android) StatusBar.setBarStyle(theme === "dark" ? "light-content" : "dark-content")
        if (open) rise()
      }}
      onDismiss={onClosed}
      onRequestClose={close.onPress}
    >
      <OpenSearch
        open={open}
        shown={shown}
        input={input}
        value={value}
        onChangeText={onChangeText}
        label={label}
        placeholder={placeholder}
        hints={hints}
        reduce={reduce}
        close={close}
        clear={clear}
        onSubmit={onSubmit}
        from={from}
      >
        {children}
      </OpenSearch>
    </Modal>
  )
}

/**
 * What the open search draws, over the whole screen. It mounts each time the search opens, so its
 * first frame starts the field at `from`: Reanimated draws an animated view's first frame from its
 * style's first run, and in `SearchOverlay` that ran at launch, before any `from`. A tap outside the
 * field and what the search found closes it, as `close` does.
 */
function OpenSearch({
  open,
  shown,
  input,
  value,
  onChangeText,
  label,
  placeholder,
  hints,
  reduce,
  close,
  clear,
  onSubmit,
  from,
  children,
}: Omit<SearchOverlayProps, "onClosed"> & {
  shown: SharedValue<number>
  input: RefObject<ComponentRef<typeof TextInput> | null>
  hints: readonly string[]
  /** The phone asks for less motion. */
  reduce: boolean
}) {
  const styles = useStyles()
  const { color } = usePalette()
  const insets = useSafeAreaInsets()
  const sides = usePageSides()
  const screen = useWindowDimensions().width
  // The field's place once open, and where it grows from: the top bar's search, or just above.
  const end = {
    x: sides.left,
    y: insets.top + (android ? space[8] : layout.topBarInset),
    width: screen - sides.left - sides.right - space[12] - size.glassCircle,
    height: size.glassCircle,
  }
  const start = (!android && from) || { ...end, y: end.y - space[8] }
  const roundEnd = screen - sides.right - size.glassCircle
  const roundStart = start.x + start.width - size.glassCircle
  const surface = useAnimatedStyle(() => ({ opacity: shown.value }))
  // The blur clears a little before the field lands, so none is left as the Modal goes.
  const blur = useAnimatedProps(() => ({
    intensity: interpolate(shown.value, [0.15, 1], [0, 100], Extrapolation.CLAMP),
  }))
  const head = useAnimatedStyle(() => ({
    // UIKit skips Liquid Glass under a parent faded below full opacity, and never draws it later.
    opacity: android ? shown.value : 1,
    transform: [{ translateY: android ? (1 - shown.value) * -space[8] : 0 }],
  }))
  const grown = useAnimatedStyle(() => {
    const p = shown.value
    return {
      width: interpolate(p, [0, 1], [start.width, end.width]),
      height: interpolate(p, [0, 1], [start.height, end.height]),
      transform: [
        { translateX: (1 - p) * (start.x - end.x) },
        { translateY: (1 - p) * (start.y - end.y) },
      ],
    }
  })
  const round = useAnimatedStyle(() => {
    const p = shown.value
    return {
      transform: [
        { translateX: (1 - p) * (roundStart - roundEnd) },
        { translateY: (1 - p) * (start.y - end.y) },
        { scale: interpolate(p, [0.3, 1], [0, 1], Extrapolation.CLAMP) },
      ],
    }
  })
  const body = useAnimatedStyle(() => ({
    opacity: interpolate(shown.value, [0.4, 1], [0, 1], Extrapolation.CLAMP),
    transform: [{ translateY: (1 - shown.value) * space[16] }],
  }))
  // The hints are drawn over the field, so the system's placeholder stays the one line read aloud.
  const hinting = open && value === "" && !reduce && hints.length > 0
  // Set on the UI thread as a key lands, so the hints leave in the frame that draws it.
  const filled = useSharedValue(value !== "")
  useEffect(() => {
    filled.value = value !== ""
  }, [value])
  const typed = useEvent<TextInputChangeEvent>(
    (event) => {
      "worklet"
      filled.value = event.text !== ""
    },
    ["onChange"],
  )
  const field = (
    <View style={styles.entry}>
      <AnimatedInput
        ref={input}
        value={value}
        onChange={typed}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmit}
        accessibilityLabel={label}
        placeholder={placeholder}
        placeholderTextColor={hinting ? "transparent" : color.textSecondary}
        maxFontSizeMultiplier={1.3}
        selectionColor={color.fieldFocus}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="search"
        style={styles.input}
      />
      {hinting && <Hints lines={[placeholder, ...hints]} filled={filled} style={styles.hint} />}
    </View>
  )
  const emptier = value !== "" && (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={clear.label}
      hitSlop={space[8]}
      onPress={clear.onPress}
      style={({ pressed }) => [styles.clear, pressed && pressable.pressed]}
    >
      <Icon name="x-bold" size={size.clearIcon} color={color.textSecondary} />
    </Pressable>
  )
  return (
    <View
      style={styles.layer}
      pointerEvents={open ? "auto" : "none"}
      onAccessibilityEscape={close.onPress}
    >
      {android ? (
        <Animated.View style={[StyleSheet.absoluteFill, styles.surface, surface]}>
          <Backdrop />
        </Animated.View>
      ) : (
        // UIKit's blur draws nothing under a faded parent, so its strength is what changes.
        <AnimatedBlur
          tint="systemMaterial"
          intensity={0}
          animatedProps={blur}
          style={StyleSheet.absoluteFill}
        />
      )}
      <Pressable
        accessible={false}
        importantForAccessibility="no"
        onPress={close.onPress}
        style={StyleSheet.absoluteFill}
      />
      <Animated.View pointerEvents="box-none" style={[styles.head, { paddingTop: end.y }, head]}>
        {android ? (
          <>
            <View
              style={[styles.androidField, { paddingLeft: sides.left, paddingRight: sides.right }]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={close.label}
                hitSlop={space[8]}
                onPress={close.onPress}
                style={({ pressed }) => pressed && pressable.pressed}
              >
                <Icon name="chevron-left" size={24} color={color.textPrimary} />
              </Pressable>
              {field}
              {emptier}
            </View>
            <View style={styles.hairline} />
          </>
        ) : (
          <View
            pointerEvents="box-none"
            style={[styles.row, { paddingLeft: sides.left, paddingRight: sides.right }]}
          >
            <Animated.View style={grown}>
              <Glass fill={color.tile} style={styles.field}>
                <Icon name="search-field" size={18} color={color.textSecondary} />
                {field}
                {emptier}
              </Glass>
            </Animated.View>
            <Animated.View style={round}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={close.label}
                onPress={close.onPress}
                style={({ pressed }) => pressed && !liquidGlass && pressable.pressed}
              >
                <Glass fill={color.control} interactive style={styles.round}>
                  <Icon name="close" size={20} color={color.textPrimary} />
                </Glass>
              </Pressable>
            </Animated.View>
          </View>
        )}
      </Animated.View>
      <Animated.View
        pointerEvents="box-none"
        style={[styles.body, { paddingLeft: sides.left, paddingRight: sides.right }, body]}
      >
        {children}
      </Animated.View>
    </View>
  )
}

/** How many times the field goes through its hints before it rests on its placeholder. */
const HINT_LOOPS = 2

/**
 * The empty field's lines over its input, its placeholder first: each holds, then rolls up and
 * fades as the next rises in. Two lines take turns on screen, so the one taking the next line is
 * always hidden as it changes.
 */
function Hints({
  lines,
  filled,
  style,
}: {
  lines: readonly string[]
  /** The field holds text, which hides the lines at once. */
  filled: SharedValue<boolean>
  style: StyleProp<TextStyle>
}) {
  // The lines as the field emptied: words that arrive later wait for the next time, rather than
  // changing a line in view.
  const [shown] = useState(lines)
  const [slots, setSlots] = useState<readonly [number, number]>([0, -1])
  const step = Math.max(...slots)
  const at = useSharedValue(0)
  const count = shown.length
  useEffect(() => {
    if (step > 0) {
      at.value = withTiming(step, {
        duration: motion.searchHintRoll,
        easing: Easing.out(Easing.cubic),
      })
    }
    if (step >= count * HINT_LOOPS) return
    const next = step + 1
    const timer = setTimeout(
      () => setSlots(([even, odd]) => (next % 2 ? [even, next] : [next, odd])),
      step ? motion.searchHintRoll + motion.searchHintHold : motion.searchHintFirst,
    )
    return () => clearTimeout(timer)
  }, [step, count])
  const hidden = useAnimatedStyle(() => ({ opacity: filled.value ? 0 : 1 }))
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[hintStyles.hints, hidden]}
    >
      {slots.map((held, slot) => (
        <Hint
          key={slot}
          step={held}
          at={at}
          line={held < 0 ? "" : shown[held % count]}
          style={style}
        />
      ))}
    </Animated.View>
  )
}

/** One of the field's lines: in view at its own step, rising in before it and rolling out after. */
function Hint({
  step,
  at,
  line,
  style,
}: {
  step: number
  at: SharedValue<number>
  line?: string
  style: StyleProp<TextStyle>
}) {
  const moving = useAnimatedStyle(() => {
    const past = Math.min(1, Math.max(-1, at.value - step))
    return {
      opacity: interpolate(past, [-0.8, 0, 0.6], [0, 1, 0], Extrapolation.CLAMP),
      transform: [{ translateY: -past * space[12] }],
    }
  })
  return (
    <Animated.View style={[hintStyles.line, moving]}>
      <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={style}>
        {line}
      </Text>
    </Animated.View>
  )
}

const hintStyles = StyleSheet.create({
  hints: { ...StyleSheet.absoluteFill, overflow: "hidden" },
  line: { ...StyleSheet.absoluteFill, justifyContent: "center" },
})

const useStyles = themedStyles(({ color }) => ({
  layer: { flex: 1 },
  surface: { backgroundColor: color.canvas },
  head: { paddingBottom: space[12] },
  row: {
    height: size.glassCircle,
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
  },
  field: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    paddingHorizontal: space[16],
    borderRadius: radius.full,
  },
  round: {
    width: size.glassCircle,
    height: size.glassCircle,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  androidField: {
    minHeight: size.field + space[8],
    flexDirection: "row",
    alignItems: "center",
    gap: space[16],
  },
  hairline: { height: StyleSheet.hairlineWidth, backgroundColor: color.divider },
  entry: { flex: 1, alignSelf: "stretch" },
  input: {
    flex: 1,
    padding: 0,
    fontFamily: type.bodyMed.fontFamily,
    fontSize: type.bodyMed.fontSize,
    color: color.textPrimary,
  },
  hint: {
    fontFamily: type.bodyMed.fontFamily,
    fontSize: type.bodyMed.fontSize,
    color: color.textSecondary,
  },
  clear: { padding: space[4] },
  body: { flex: 1 },
}))
