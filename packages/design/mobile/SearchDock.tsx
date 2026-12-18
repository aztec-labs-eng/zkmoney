import { GlassContainer, GlassView } from "expo-glass-effect"
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentRef,
  type ReactNode,
} from "react"
import {
  BackHandler,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type KeyboardEvent,
} from "react-native"
import Animated, {
  Easing,
  Extrapolation,
  KeyboardState,
  interpolate,
  runOnJS,
  useAnimatedKeyboard,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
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
const AnimatedGlass = Animated.createAnimatedComponent(GlassView)
/** Holds the dock's pieces. From iOS 26 it lets one piece of glass flow out of another. */
const Stack = liquidGlass ? GlassContainer : View

/**
 * The dock's spring: it settles in about 0.4 s and overshoots by about 3%. It rests once about 1% of
 * its travel is left (`energyThreshold` is a share of the energy it starts with), since Reanimated's
 * default rests later and the field keeps its old query until the card has gone.
 */
const SPRING = { damping: 24, stiffness: 260, mass: 1, energyThreshold: 1e-4 }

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

/** What the card's scroll view reports to the dock, which sizes the card to what it holds. */
export interface SearchDockScroll {
  onContentSizeChange(width: number, height: number): void
}

export interface SearchDockProps<K extends string> {
  menu: SearchDockMenu<K>
  /** The search is open: what it found shows over the dock, and the page dims under it. */
  open: boolean
  /** The field took focus, which opens the search. */
  onOpen(): void
  /** Closes the search: a tap on the dimmed page, Android's back, VoiceOver's escape, and the grid button. */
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
  /** The search has closed and its card has gone back into the field. */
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
   * What the search found, on a card over the dock: a ScrollView no taller than what it holds
   * (`flexGrow: 0`) that may shrink (`flexShrink: 1`), so it scrolls once the card meets the top bar.
   * It passes `scroll`'s `onContentSizeChange` on, so the card grows and shrinks with what it holds.
   */
  children(scroll: SearchDockScroll): ReactNode
}

/**
 * The phone shell's bottom bar in place of the tab bar: a grid button and a search field that is
 * always at full width. The grid grows into one panel that lists the tabs over the dimmed page, the
 * open one in the action fill, and turns into a cross that closes it, as a tap outside does.
 * VoiceOver reads the grid button by the tabs it lists, and the open one. The field is the search:
 * focused, it rises with the keyboard, the page dims under it, and what the search found shows on a
 * card that grows out of the field, as tall as what it holds. The grid stays beside it and leaves the
 * search for the menu. Each piece folds back into what it came from, on one spring. From iOS 26 the
 * pieces are Liquid Glass in one container, so a piece flows out of another as it parts from it.
 * Everything comes at once when the phone asks for less motion.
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
  const [listing, setListing] = useState(false)
  const { lift, focus, blur } = useLift(frame.y + frame.height)
  const veil = usePresence(open || listing, reduce)
  const card = usePresence(open, reduce, onClosed)
  const tabs = usePresence(listing, reduce)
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

  const top = insets.top + layout.topBarInset + size.iconButton + space[16]
  const bottom = Math.max(insets.bottom, space[8]) + space[8]
  const pad = useDerivedValue(() => Math.max(bottom, lift.value + space[8]))
  const rest = useAnimatedStyle(() => ({ paddingBottom: pad.value }))

  // The card's height follows what it holds, on the spring, no taller than the room above the dock.
  const shown = useSharedValue(0)
  const scroll: SearchDockScroll = {
    onContentSizeChange(_, height) {
      const next = height + 2 * space[8]
      if (card.p.value === 0 || shown.value === 0) shown.value = next
      else shown.value = drive(next, reduce)
    },
  }
  useEffect(() => {
    if (!card.mounted) shown.value = 0
  }, [card.mounted])
  const room = useDerivedValue(() => frame.height - top - pad.value - size.dock - space[10])
  const cardHeight = useDerivedValue(() => Math.max(0, Math.min(shown.value, room.value)))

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
      {veil.mounted && <Veil p={veil.p} modal={modal} onPress={dismiss} />}
      <Animated.View
        pointerEvents="box-none"
        style={[
          styles.column,
          { paddingTop: top, paddingLeft: sides.left, paddingRight: sides.right },
          rest,
        ]}
      >
        {/* From iOS 26 the stack takes every touch on its area. So it spans only its pieces, with room
            for the menu while the menu shows, since glass outside it takes no touch, and a tap between
            the pieces closes what is open. */}
        <Stack
          pointerEvents="box-none"
          style={[
            styles.stack,
            tabs.mounted && { minHeight: size.dock + space[16] + menuHeight(menu.tabs.length) },
          ]}
          spacing={space[8]}
        >
          <Pressable
            accessible={false}
            importantForAccessibility="no"
            pointerEvents={modal ? "auto" : "none"}
            onPress={dismiss}
            style={StyleSheet.absoluteFill}
          />
          {card.mounted && <CardShape p={card.p} height={cardHeight} />}
          {card.mounted && (
            <CardBody p={card.p} open={open} height={cardHeight}>
              {children(scroll)}
            </CardBody>
          )}
          <View pointerEvents="box-none" style={styles.row}>
            <View pointerEvents="box-none">
              {tabs.mounted && (
                <MorphMenu
                  p={tabs.p}
                  listing={listing}
                  menu={menu}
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
                style={({ pressed }) => pressed && !liquidGlass && pressable.pressed}
              >
                <Surface interactive style={styles.grid}>
                  <GridIcon p={tabs.p} />
                </Surface>
              </Pressable>
            </View>
            <Surface
              style={[
                styles.field,
                !liquidGlass && styles.solidField,
                !liquidGlass && open && styles.focused,
                !liquidGlass && disabled && styles.off,
              ]}
            >
              <View style={[styles.fieldInside, liquidGlass && disabled && styles.off]}>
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
          </View>
        </Stack>
      </Animated.View>
    </View>
  )
}

/** Springs a shared value to `to`, at once when the phone asks for less motion. */
function drive(to: number, reduce: boolean, done?: (finished?: boolean) => void): number {
  if (reduce) return withTiming(to, { duration: 0 }, done)
  return withSpring(to, SPRING, done)
}

/** A piece of the dock: regular Liquid Glass from iOS 26, else a plain fill with the dock shadow. */
function Surface({
  interactive,
  style,
  children,
}: {
  interactive?: boolean
  style?: ComponentProps<typeof Animated.View>["style"]
  children?: ReactNode
}) {
  const styles = useStyles()
  if (!liquidGlass) {
    return <Animated.View style={[styles.solid, styles.lift, style]}>{children}</Animated.View>
  }
  return (
    <AnimatedGlass glassEffectStyle="regular" isInteractive={interactive} style={style}>
      {children}
    </AnimatedGlass>
  )
}

/** The page under the open search or menu, dimmed in its own color. A tap on it closes them. */
function Veil({ p, modal, onPress }: { p: SharedValue<number>; modal: boolean; onPress(): void }) {
  const styles = useStyles()
  const tint = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, p.value)) * opacity.dockScrim,
  }))
  return (
    <View pointerEvents={modal ? "auto" : "none"} style={StyleSheet.absoluteFill}>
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

/**
 * The card's surface, drawn apart from what it holds so its shape can grow out of the field and
 * back into it. Its place counts up from the bar's lower edge, which holds still as the card's height
 * changes.
 */
function CardShape({ p, height }: { p: SharedValue<number>; height: SharedValue<number> }) {
  const styles = useStyles()
  const above = size.dock + space[10]
  const shape = useAnimatedStyle(() => {
    const t = p.value
    return {
      left: interpolate(t, [0, 1], [above, 0]),
      // The spring's undershoot as it closes would push the shape under the field.
      bottom: Math.max(0, interpolate(t, [0, 1], [0, above])),
      height: interpolate(t, [0, 1], [size.dock, height.value]),
      borderRadius: interpolate(t, [0, 1], [size.dock / 2, radius[24]], Extrapolation.CLAMP),
    }
  })
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Surface style={[styles.shape, shape]} />
    </View>
  )
}

/** What the card holds, over its shape, at the card's height. It shows once the card has grown. */
function CardBody({
  p,
  open,
  height,
  children,
}: {
  p: SharedValue<number>
  open: boolean
  height: SharedValue<number>
  children: ReactNode
}) {
  const styles = useStyles()
  const slot = useAnimatedStyle(() => ({ height: height.value }))
  const style = useRise(p)
  return (
    <Animated.View pointerEvents={open ? "box-none" : "none"} style={slot}>
      <Animated.View style={[styles.body, style]}>{children}</Animated.View>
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

/** The menu: one panel that grows out of the grid and back into it, listing the tabs. */
function MorphMenu<K extends string>({
  p,
  listing,
  menu,
  onPick,
}: {
  p: SharedValue<number>
  listing: boolean
  menu: SearchDockMenu<K>
  onPick(name: K): void
}) {
  const styles = useStyles()
  const height = menuHeight(menu.tabs.length)
  const shape = useAnimatedStyle(() => {
    const t = p.value
    return {
      width: interpolate(t, [0, 1], [size.dock, MENU_WIDTH]),
      height: interpolate(t, [0, 1], [size.dock, height]),
      bottom: Math.max(0, interpolate(t, [0, 1], [0, size.dock + space[16]])),
      borderRadius: interpolate(
        t,
        [0, 1],
        [size.dock / 2, radius[24] + space[4]],
        Extrapolation.CLAMP,
      ),
    }
  })
  const rows = useRise(p)
  return (
    <View pointerEvents="box-none" style={styles.menu}>
      <Surface style={[styles.menuShape, shape]} />
      <Animated.View
        pointerEvents={listing ? "box-none" : "none"}
        style={[styles.menuRows, { height, bottom: size.dock + space[16] }, rows]}
      >
        {menu.tabs.map((tab) => {
          const on = tab.name === menu.activeTab
          return (
            <Pressable
              key={tab.name}
              accessibilityRole="button"
              accessibilityLabel={tab.label}
              accessibilityState={{ selected: on }}
              onPress={() => onPick(tab.name)}
              style={({ pressed }) => [
                styles.menuRow,
                on && styles.tabOn,
                pressed && pressable.pressed,
              ]}
            >
              <Disc icon={tab.icon} size={size.rowMark} tone={on ? "onBrand" : "control"} />
              <Text variant="label" tone={on ? "white" : "primary"} maxFontSizeMultiplier={1.3}>
                {tab.label}
              </Text>
            </Pressable>
          )
        })}
      </Animated.View>
    </View>
  )
}

/** The menu's width once open. */
const MENU_WIDTH = 216

/** The menu's height once open, for `count` tabs. */
function menuHeight(count: number) {
  return count * size.dockTab + (count - 1) * space[4] + 2 * space[8]
}

/** What the card or the menu holds, fading in and rising once its shape has nearly grown. */
function useRise(p: SharedValue<number>) {
  return useAnimatedStyle(() => ({
    opacity: interpolate(p.value, [0.55, 1], [0, 1], Extrapolation.CLAMP),
    transform: [{ translateY: (1 - p.value) * space[12] }],
  }))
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
  const android = timed.lift
  const lift = useDerivedValue(() => {
    if (keyboard) return owner.value ? keyboard.height.value : 0
    return android.value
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
 * Keeps what `on` shows mounted while it goes, and springs `p` to 1 as it comes and back to 0 as
 * it goes. `onGone` runs once what showed has gone.
 */
function usePresence(on: boolean, reduce: boolean, onGone?: () => void) {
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
    p.value = drive(on ? 1 : 0, reduce, (finished) => {
      "worklet"
      if (finished && !on) runOnJS(gone)()
    })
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
  column: { ...StyleSheet.absoluteFill, justifyContent: "flex-end" },
  stack: { justifyContent: "flex-end", gap: space[10] },
  solid: { backgroundColor: color.float },
  lift: { boxShadow: shadow.dock },
  shape: { position: "absolute", right: 0 },
  body: { flex: 1, padding: space[8] },
  row: { flexDirection: "row", alignItems: "center", gap: space[10] },
  grid: {
    width: size.dock,
    height: size.dock,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  tabOn: { backgroundColor: color.action, backgroundImage: gradient.brand },
  menu: { position: "absolute", left: 0, bottom: 0, width: MENU_WIDTH, height: 0 },
  menuShape: { position: "absolute", left: 0 },
  menuRows: {
    position: "absolute",
    left: 0,
    width: MENU_WIDTH,
    padding: space[8],
    gap: space[4],
  },
  menuRow: {
    minHeight: size.dockTab,
    flexDirection: "row",
    alignItems: "center",
    gap: space[10],
    paddingLeft: space[6],
    paddingRight: space[20],
    borderRadius: radius.full,
  },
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
