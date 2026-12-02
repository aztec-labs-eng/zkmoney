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
  TextInput,
  View,
  useWindowDimensions,
  type LayoutRectangle,
} from "react-native"
import type { SharedValue } from "react-native-reanimated"
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedProps,
  useAnimatedStyle,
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

export interface SearchOverlayProps {
  open: boolean
  value: string
  onChangeText(text: string): void
  /** What VoiceOver calls the field. */
  label: string
  placeholder: string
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
  close,
  clear,
  onSubmit,
  from,
  children,
}: Omit<SearchOverlayProps, "onClosed"> & {
  shown: SharedValue<number>
  input: RefObject<ComponentRef<typeof TextInput> | null>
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
  const field = (
    <TextInput
      ref={input}
      value={value}
      onChangeText={onChangeText}
      onSubmitEditing={onSubmit}
      accessibilityLabel={label}
      placeholder={placeholder}
      placeholderTextColor={color.textSecondary}
      maxFontSizeMultiplier={1.3}
      selectionColor={color.fieldFocus}
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      returnKeyType="search"
      style={styles.input}
    />
  )
  const emptier = value !== "" && (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={clear.label}
      hitSlop={space[8]}
      onPress={clear.onPress}
      style={({ pressed }) => [styles.clear, pressed && pressable.pressed]}
    >
      <Icon name="x-bold" size={size.exampleIcon} color={color.textSecondary} />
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
  input: {
    flex: 1,
    alignSelf: "stretch",
    fontFamily: type.bodyMed.fontFamily,
    fontSize: type.bodyMed.fontSize,
    color: color.textPrimary,
  },
  clear: { padding: space[4] },
  body: { flex: 1 },
}))
