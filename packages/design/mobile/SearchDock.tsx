import { BlurView } from "expo-blur"
import { GlassView } from "expo-glass-effect"
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react"
import {
  BackHandler,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type KeyboardEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native"
import Animated, {
  Easing,
  Extrapolation,
  KeyboardState,
  interpolate,
  runOnJS,
  useAnimatedKeyboard,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withTiming,
  type SharedValue,
} from "react-native-reanimated"
import { useSafeAreaFrame, useSafeAreaInsets } from "react-native-safe-area-context"
import { copy } from "./SearchDock.copy"
import { Disc } from "./Disc"
import { liquidGlass } from "./Glass"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { useReduceMotion } from "./reduceMotion"
import { Text } from "./Text"
import { easing, layout, motion, opacity, radius, size, space, type } from "./tokens"
import { themedStyles, usePalette } from "./theme"
import { usePageSides } from "./usePageSides"

const ios = Platform.OS === "ios"
const AnimatedBlur = Animated.createAnimatedComponent(BlurView)

/** How long the search and the menu take to come and go, in ms, and their curve. */
const DURATION = 340
const CURVE = Easing.bezier(0.25, 0.8, 0.25, 1)
/** Between one tab rising out of the grid and the next, in ms. */
const STAGGER = 35
/** How strongly the page blurs under the open search or menu on iOS 26, out of 100. */
const BLUR = 90

export interface SearchDockTab<K extends string> {
  name: K
  icon: IconName
  label: string
}

/** The grid button's menu: the tabs it lists, top to bottom, and the one that is open. */
export interface SearchDockMenu<K extends string> {
  tabs: readonly SearchDockTab<K>[]
  activeTab: K
  /** Called when someone picks a tab, the open one included. */
  onTabChange(name: K): void
}

export interface SearchDockProps<K extends string> {
  menu: SearchDockMenu<K>
  /** The search is open: what it found shows on the page over the dock, and the page dims under it. */
  open: boolean
  /** The field took focus, which opens the search. */
  onOpen(): void
  /**
   * Closes the search: a tap on the dimmed page, the close button beside the field, Android's back
   * and VoiceOver's escape.
   */
  onClose(): void
  value: string
  onChangeText(text: string): void
  /** What VoiceOver calls the field. */
  label: string
  /** What the empty field shows, and all that VoiceOver and TalkBack read of it. */
  placeholder: string
  /** Empties the field: a cross at its end while it holds text. */
  clear: { label: string; onPress(): void }
  /** The keyboard's Go key. */
  onSubmit?(): void
  /** The search has closed and what it found has faded out. */
  onClosed?(): void
  /**
   * The menu or the search is open, so the rest of the screen should leave TalkBack's reach, as
   * VoiceOver's modal view keeps it out on iOS.
   */
  onModalChange?(modal: boolean): void
  /** The field takes no typing, as while the account it would search for has not opened. */
  disabled?: boolean
  /** A page with its own head is open: the dock steps aside, as the tab bar does. */
  hidden?: boolean
  /**
   * What the search found, on the page between the top bar and the dock: a ScrollView no taller than
   * what it holds (`flexGrow: 0`) that may shrink (`flexShrink: 1`), so it scrolls once it fills
   * the room.
   */
  children: ReactNode
}

/**
 * The phone shell's bottom bar in place of the tab bar: a grid button and a search field that is
 * always at full width, as iOS 26's own search draws it. The grid raises the tabs as a stack of
 * pills over the dimmed page, one after another, the open one in the action fill, and turns into a
 * cross that closes them, as a tap outside does. VoiceOver reads the grid button by the tabs it lists,
 * and the open one. The field is the search: focused, it rises with the keyboard, the grid steps aside
 * for a close button at the field's end, the page dims and blurs, and what the search found shows on
 * the page itself. From iOS 26 the pieces are Liquid Glass. Everything comes at once when the phone
 * asks for less motion.
 */
export function SearchDock<K extends string>({
  menu,
  open,
  onOpen,
  onClose,
  value,
  onChangeText,
  label,
  placeholder,
  clear,
  onSubmit,
  onClosed,
  onModalChange,
  disabled,
  hidden,
  children,
}: SearchDockProps<K>) {
  const styles = useStyles()
  const { color } = usePalette()
  const insets = useSafeAreaInsets()
  const frame = useSafeAreaFrame()
  const sides = usePageSides()
  const reduce = useReduceMotion()
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  const glass = liquidGlass
  const [listing, setListing] = useState(false)
  const { lift, focus, blur } = useLift(frame.y + frame.height)
  const veil = usePresence(open || listing, reduce)
  const results = usePresence(open, reduce, 0, onClosed)
  // The menu stays until its last pill has gone back into the grid.
  const tabs = usePresence(listing, reduce, STAGGER * Math.max(0, menu.tabs.length - 1))
  const modal = open || listing

  const wasOpen = useRef(open)
  useEffect(() => {
    if (wasOpen.current && !open) input.current?.blur()
    wasOpen.current = open
  }, [open])
  useEffect(() => {
    onModalChange?.(modal)
  }, [modal])
  useEffect(() => {
    if (!hidden) return
    // The field unmounts without a blur.
    blur()
    setListing(false)
    if (open) onClose()
  }, [hidden])
  const dismiss = () => {
    setListing(false)
    if (open) onClose()
  }
  useEffect(() => {
    if (!modal) return
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      dismiss()
      return true
    })
    return () => back.remove()
  }, [modal, open])

  const bottom = Math.max(insets.bottom, space[8]) + space[8]
  const rest = useAnimatedStyle(() => ({
    paddingBottom: Math.max(bottom, lift.value + space[8]),
  }))
  const activeLabel = menu.tabs.find((tab) => tab.name === menu.activeTab)?.label
  if (hidden) return null
  // The root keeps its native view. Fabric would add one only once `accessibilityViewIsModal` turns
  // on, and moving the focused field into it would take the keyboard down.
  return (
    <View
      collapsable={false}
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      accessibilityViewIsModal={modal}
      onAccessibilityEscape={modal ? dismiss : undefined}
    >
      <View
        pointerEvents="none"
        style={[styles.fade, { height: bottom + size.dock + 2 * space[40] }]}
      />
      {veil.mounted && <Veil p={veil.p} modal={modal} glass={glass} onPress={dismiss} />}
      <Animated.View
        pointerEvents="box-none"
        style={[
          styles.column,
          {
            paddingTop: insets.top + layout.topBarInset + size.iconButton + space[16],
            paddingLeft: sides.left,
            paddingRight: sides.right,
          },
          rest,
        ]}
      >
        {results.mounted && (
          <PageResults p={results.p} open={open}>
            {children}
          </PageResults>
        )}
        <View pointerEvents="box-none" style={styles.row}>
          <Tuck p={results.p} side="start" glass={glass}>
            {tabs.mounted && (
              <PillMenu
                listing={listing}
                menu={menu}
                reduce={reduce}
                glass={glass}
                onPick={(name) => {
                  setListing(false)
                  menu.onTabChange(name)
                }}
              />
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                listing ? copy.close : menu.tabs.map((tab) => tab.label).join(", ")
              }
              accessibilityState={{ expanded: listing }}
              accessibilityValue={activeLabel ? { text: activeLabel } : undefined}
              onPress={() => {
                if (open) onClose()
                setListing(!listing)
              }}
              style={({ pressed }) => pressed && !glass && pressable.pressed}
            >
              <Surface glass={glass} interactive style={[styles.grid, !glass && styles.lift]}>
                <GridIcon p={tabs.p} />
              </Surface>
            </Pressable>
          </Tuck>
          <Surface
            glass={glass}
            style={[
              styles.field,
              !glass && styles.lift,
              !glass && styles.solidField,
              !glass && open && styles.focused,
              !glass && disabled && styles.off,
            ]}
          >
            <View style={[styles.fieldInside, glass && disabled && styles.off]}>
              <Icon
                name="search-field"
                size={20}
                color={open ? color.action : color.textSecondary}
              />
              <TextInput
                ref={input}
                value={value}
                onChangeText={onChangeText}
                onFocus={() => {
                  focus()
                  setListing(false)
                  if (!open) onOpen()
                }}
                onBlur={blur}
                onSubmitEditing={onSubmit}
                submitBehavior="submit"
                accessibilityLabel={label}
                accessibilityState={{ disabled }}
                editable={!disabled}
                placeholder={placeholder}
                placeholderTextColor={color.textSecondary}
                maxFontSizeMultiplier={1.3}
                selectionColor={color.fieldFocus}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                returnKeyType="go"
                style={styles.input}
              />
              {value !== "" && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={clear.label}
                  hitSlop={space[12]}
                  onPress={clear.onPress}
                  style={({ pressed }) => [styles.clear, pressed && pressable.pressed]}
                >
                  <Icon name="x-bold" size={size.clearIcon} color={color.textSecondary} />
                </Pressable>
              )}
            </View>
          </Surface>
          <Tuck p={results.p} side="end" glass={glass}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={copy.close}
              onPress={dismiss}
              style={({ pressed }) => pressed && !glass && pressable.pressed}
            >
              <Surface glass={glass} interactive style={[styles.grid, !glass && styles.lift]}>
                <Icon name="close" size={size.menuIcon} color={color.textPrimary} />
              </Surface>
            </Pressable>
          </Tuck>
        </View>
      </Animated.View>
    </View>
  )
}

/** Runs a shared value to `to` on the dock's curve, at once when the phone asks for less motion. */
function drive(to: number, reduce: boolean, done?: (finished?: boolean) => void): number {
  return withTiming(to, { duration: reduce ? 0 : DURATION, easing: CURVE }, done)
}

/** A piece of the dock: regular Liquid Glass with `glass`, else a plain fill. */
function Surface({
  glass,
  interactive,
  style,
  children,
}: {
  glass: boolean
  interactive?: boolean
  style?: StyleProp<ViewStyle>
  children?: ReactNode
}) {
  const styles = useStyles()
  if (!glass) return <View style={[styles.solid, style]}>{children}</View>
  return (
    <GlassView glassEffectStyle="regular" isInteractive={interactive} style={style}>
      {children}
    </GlassView>
  )
}

/**
 * The page under the open search or menu: blurred on iOS 26, then dimmed in its own color, lighter
 * over the blur. A tap on it closes them.
 */
function Veil({
  p,
  modal,
  glass,
  onPress,
}: {
  p: SharedValue<number>
  modal: boolean
  glass: boolean
  onPress(): void
}) {
  const styles = useStyles()
  const blurred = ios && glass
  const dim = blurred ? opacity.dockBlurScrim : opacity.dockScrim
  const tint = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, p.value)) * dim,
  }))
  // UIKit's blur draws nothing under a faded parent, so its strength is what changes.
  const strength = useAnimatedProps(() => ({
    intensity: interpolate(p.value, [0, 1], [0, BLUR], Extrapolation.CLAMP),
  }))
  return (
    <View pointerEvents={modal ? "auto" : "none"} style={StyleSheet.absoluteFill}>
      {blurred && (
        <AnimatedBlur
          tint="systemUltraThinMaterial"
          intensity={0}
          animatedProps={strength}
          style={StyleSheet.absoluteFill}
        />
      )}
      <Animated.View style={[StyleSheet.absoluteFill, styles.scrim, tint]} />
      <Pressable
        accessible={false}
        importantForAccessibility="no"
        onPress={onPress}
        style={StyleSheet.absoluteFill}
      />
    </View>
  )
}

/** What the search found, on the page itself under the top bar, rising as it fades in. */
function PageResults({
  p,
  open,
  children,
}: {
  p: SharedValue<number>
  open: boolean
  children: ReactNode
}) {
  const styles = useStyles()
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(p.value, [0.2, 1], [0, 1], Extrapolation.CLAMP),
    transform: [{ translateY: (1 - p.value) * space[24] }],
  }))
  return (
    <Animated.View pointerEvents={open ? "box-none" : "none"} style={[styles.results, style]}>
      {children}
    </Animated.View>
  )
}

/**
 * The grid button and its menu, or the close button at the field's end, stepping aside as the search
 * opens (`p`): the grid leaves the field all the width, and the close button comes in. Glass only
 * shrinks, since UIKit draws none under a faded parent.
 */
function Tuck({
  p,
  side,
  glass,
  children,
}: {
  p: SharedValue<number>
  side: "start" | "end"
  glass: boolean
  children: ReactNode
}) {
  const style = useAnimatedStyle(() => {
    const t = Math.min(1, Math.max(0, p.value))
    const shown = side === "start" ? 1 - t : t
    const margin = (shown - 1) * space[10]
    return {
      width: shown * size.dock,
      marginRight: side === "start" ? margin : 0,
      marginLeft: side === "end" ? margin : 0,
      opacity: glass ? 1 : interpolate(shown, [0, 0.4], [0, 1], Extrapolation.CLAMP),
      transform: [{ scale: interpolate(shown, [0, 1], [glass ? 0 : 0.4, 1]) }],
    }
  })
  return (
    <Animated.View pointerEvents="box-none" style={[{ alignItems: "center" }, style]}>
      {children}
    </Animated.View>
  )
}

/** The grid turning into the cross that closes its menu. */
function GridIcon({ p }: { p: SharedValue<number> }) {
  const { color } = usePalette()
  const grid = useAnimatedStyle(() => ({
    opacity: interpolate(p.value, [0, 0.6], [1, 0], Extrapolation.CLAMP),
    transform: [
      { rotate: `${p.value * 90}deg` },
      { scale: interpolate(p.value, [0, 1], [1, 0.6]) },
    ],
  }))
  const cross = useAnimatedStyle(() => ({
    opacity: interpolate(p.value, [0.4, 1], [0, 1], Extrapolation.CLAMP),
    transform: [
      { rotate: `${(p.value - 1) * 90}deg` },
      { scale: interpolate(p.value, [0, 1], [0.6, 1]) },
    ],
  }))
  return (
    <View style={{ width: size.menuIcon, height: size.menuIcon }}>
      <Animated.View style={[StyleSheet.absoluteFill, grid]}>
        <Icon name="grid" size={size.menuIcon} color={color.textPrimary} />
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, cross]}>
        <Icon name="close" size={size.menuIcon} color={color.textPrimary} />
      </Animated.View>
    </View>
  )
}

/** The menu: a stack of pills over the grid, rising out of it one after another. */
function PillMenu<K extends string>({
  listing,
  menu,
  reduce,
  glass,
  onPick,
}: {
  listing: boolean
  menu: SearchDockMenu<K>
  reduce: boolean
  glass: boolean
  onPick(name: K): void
}) {
  const styles = useStyles()
  return (
    <View pointerEvents={listing ? "box-none" : "none"} style={styles.tabs}>
      {menu.tabs.map((tab, index) => (
        <Pill
          key={tab.name}
          tab={tab}
          on={tab.name === menu.activeTab}
          below={menu.tabs.length - 1 - index}
          above={index}
          listing={listing}
          reduce={reduce}
          glass={glass}
          onPress={() => onPick(tab.name)}
        />
      ))}
    </View>
  )
}

/**
 * A tab's pill, on its own clock: it rises out of the grid after the pills `below` it, and goes back
 * after the ones `above` it.
 */
function Pill({
  tab,
  on,
  below,
  above,
  listing,
  reduce,
  glass,
  onPress,
}: {
  tab: SearchDockTab<string>
  on: boolean
  below: number
  above: number
  listing: boolean
  reduce: boolean
  glass: boolean
  onPress(): void
}) {
  const styles = useStyles()
  const t = useSharedValue(0)
  useEffect(() => {
    const wait = reduce ? 0 : (listing ? below : above) * STAGGER
    t.value = withDelay(wait, drive(listing ? 1 : 0, reduce))
  }, [listing, reduce])
  // From the pill's middle down to the grid's middle.
  const drop = size.dock / 2 + space[32] + below * (size.dockTab + space[10]) + size.dockTab / 2
  const style = useAnimatedStyle(() => ({
    opacity: glass ? 1 : interpolate(t.value, [0, 0.35], [0, 1], Extrapolation.CLAMP),
    transform: [
      { translateY: (1 - t.value) * drop },
      { scale: interpolate(t.value, [0, 1], [glass ? 0.2 : 0.5, 1]) },
    ],
  }))
  return (
    <Animated.View style={[styles.fromLeft, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tab.label}
        accessibilityState={{ selected: on }}
        onPress={onPress}
        style={({ pressed }) => pressed && !glass && pressable.pressed}
      >
        <Surface
          glass={glass}
          interactive
          style={[styles.tab, !glass && styles.lift, on && styles.tabOn]}
        >
          <View style={styles.tabInside}>
            <Disc icon={tab.icon} size={size.rowMark} tone={on ? "onBrand" : "control"} />
            <Text variant="label" tone={on ? "white" : "primary"} maxFontSizeMultiplier={1.3}>
              {tab.label}
            </Text>
          </View>
        </Surface>
      </Pressable>
    </Animated.View>
  )
}

/**
 * How far the keyboard reaches up over the screen while the dock's field has focus, on the UI
 * thread, with the field's `focus` and `blur` to call. On iOS it follows the keyboard's frame each
 * frame. On Android it catches up once the keyboard is up, since Android says nothing sooner. `end` is
 * the screen's lower edge in the window.
 */
function useLift(end: number) {
  const timed = useTimedLift(end)
  const keyboard = useIosKeyboard()
  const focused = useSharedValue(false)
  // The dock's field has the keyboard, or the keyboard it had is still going down.
  const owner = useSharedValue(false)
  useAnimatedReaction(
    () => keyboard?.state.value,
    (state) => {
      if (!focused.value && state === KeyboardState.CLOSED) owner.value = false
    },
  )
  const lift = useDerivedValue(() => {
    if (keyboard) return owner.value ? keyboard.height.value : 0
    return timed.lift.value
  })
  return {
    lift,
    focus() {
      timed.focus()
      focused.value = true
      owner.value = true
    },
    blur() {
      timed.blur()
      focused.value = false
      if (!keyboard || keyboard.state.value === KeyboardState.CLOSED) owner.value = false
    },
  }
}

/** The keyboard's height and state on the UI thread, on iOS only. */
const useIosKeyboard: () => ReturnType<typeof useAnimatedKeyboard> | undefined = ios
  ? () => useAnimatedKeyboard()
  : () => undefined

/** The keyboard's reach on Android, eased on the keyboard's curve once Android tells of it. */
function useTimedLift(end: number) {
  const lift = useSharedValue(0)
  const focused = useRef(false)
  const last = useRef({ overlap: 0, duration: 0 })
  const move = (to: number, duration?: number) => {
    lift.value = withTiming(to, {
      duration: duration || motion.search,
      easing: Easing.bezier(...easing.keyboard),
    })
  }
  useEffect(() => {
    if (ios) return
    // A keyboard for another field moves nothing, but one going away always lets the dock down.
    const subscriptions = [
      Keyboard.addListener("keyboardDidShow", (e: KeyboardEvent) => {
        const overlap = Math.max(0, end - e.endCoordinates.screenY)
        last.current = { overlap, duration: e.duration }
        if (overlap === 0 || focused.current) move(overlap, e.duration)
      }),
      Keyboard.addListener("keyboardDidHide", () => {
        last.current = { overlap: 0, duration: 0 }
        move(0)
      }),
    ]
    return () => subscriptions.forEach((subscription) => subscription.remove())
  }, [end])
  return {
    lift,
    focus() {
      focused.current = true
      if (last.current.overlap > 0) move(last.current.overlap, last.current.duration)
    },
    blur() {
      focused.current = false
    },
  }
}

/**
 * Keeps what `on` shows mounted while it goes, and runs `p` to 1 as it comes and back to 0 as it
 * goes. Going waits `hold` ms first. `onGone` runs once what showed has gone.
 */
function usePresence(on: boolean, reduce: boolean, hold = 0, onGone?: () => void) {
  const p = useSharedValue(on ? 1 : 0)
  const [mounted, setMounted] = useState(on)
  if (on && !mounted) setMounted(true)
  const latest = useRef(onGone)
  useEffect(() => {
    latest.current = onGone
  })
  const wasOn = useRef(on)
  // `on` turned false and what showed has yet to go.
  const going = useRef(false)
  useEffect(() => {
    going.current = wasOn.current ? !on : going.current && !on
    wasOn.current = on
    const gone = () => {
      if (wasOn.current) return
      setMounted(false)
      if (!going.current) return
      going.current = false
      latest.current?.()
    }
    const run = drive(on ? 1 : 0, reduce, (finished) => {
      "worklet"
      if (finished && !on) runOnJS(gone)()
    })
    p.value = on || reduce || hold === 0 ? run : withDelay(hold, run)
  }, [on, reduce])
  return { mounted, p }
}

const useStyles = themedStyles(({ color, gradient, shadow }) => ({
  fade: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundImage: gradient.dockFade,
  },
  scrim: { backgroundColor: color.canvas },
  column: { ...StyleSheet.absoluteFill, justifyContent: "flex-end", gap: space[10] },
  results: { flex: 1 },
  solid: { backgroundColor: color.float },
  lift: { boxShadow: shadow.dock },
  row: { flexDirection: "row", alignItems: "center", gap: space[10] },
  grid: {
    width: size.dock,
    height: size.dock,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  tabs: {
    position: "absolute",
    left: 0,
    bottom: size.dock + space[32],
    alignItems: "flex-start",
    gap: space[10],
  },
  fromLeft: { transformOrigin: "0% 50%" },
  tab: { minHeight: size.dockTab, borderRadius: radius.full, justifyContent: "center" },
  tabInside: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[10],
    paddingLeft: space[6],
    paddingRight: space[20],
  },
  tabOn: { backgroundColor: color.action, backgroundImage: gradient.brand },
  field: { flex: 1, height: size.dock, borderRadius: radius.full },
  solidField: { borderWidth: 1, borderColor: color.float },
  fieldInside: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space[10],
    paddingLeft: space[16],
    paddingRight: space[16],
  },
  focused: { borderColor: color.fieldFocus },
  off: { opacity: opacity.off },
  input: {
    flex: 1,
    alignSelf: "stretch",
    padding: 0,
    fontFamily: type.cta.fontFamily,
    fontSize: type.cta.fontSize,
    color: color.textPrimary,
  },
  clear: { padding: space[4] },
}))
