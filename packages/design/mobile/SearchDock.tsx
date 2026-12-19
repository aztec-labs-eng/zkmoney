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
} from "react-native"
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated"
import { useSafeAreaFrame, useSafeAreaInsets } from "react-native-safe-area-context"
import { copy } from "./SearchDock.copy"
import { Disc } from "./Disc"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { useReduceMotion } from "./reduceMotion"
import { Text } from "./Text"
import { easing, layout, motion, opacity, radius, size, space, type } from "./tokens"
import { themedStyles, usePalette } from "./theme"
import { usePageSides } from "./usePageSides"

const ios = Platform.OS === "ios"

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
  /** The search has closed and its card has faded out. */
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
   */
  children: ReactNode
}

/**
 * The phone shell's bottom bar in place of the tab bar: a grid button and a search field that is
 * always at full width. The grid raises the tabs as a stack of pills over the dimmed page, the open
 * one in the action fill, and turns into a cross that closes them, as a tap outside does. VoiceOver
 * reads the grid button by the tabs it lists, and the open one. The field is the search: focused, it
 * rises with the keyboard, the page dims under it, and what the search found shows on a card above
 * it. The grid stays beside it and leaves the search for the menu. The page fades into the canvas
 * under the dock. The menu and the card fade in, at once when the phone asks for less motion.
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
  const card = usePresence(open, reduce, space[16], onClosed)
  const tabs = usePresence(listing, reduce, space[16])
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
      {veil.mounted && (
        <Animated.View
          pointerEvents={modal ? "auto" : "none"}
          style={[StyleSheet.absoluteFill, veil.style]}
        >
          <View style={[StyleSheet.absoluteFill, styles.scrim]} />
          <Pressable
            accessible={false}
            importantForAccessibility="no"
            onPress={dismiss}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      )}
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
        {card.mounted && (
          <Animated.View pointerEvents={open ? "auto" : "none"} style={[styles.card, card.style]}>
            {children}
          </Animated.View>
        )}
        <View pointerEvents="box-none" style={styles.row}>
          <View pointerEvents="box-none">
            {tabs.mounted && (
              <Animated.View
                pointerEvents={listing ? "box-none" : "none"}
                style={[styles.tabs, tabs.style]}
              >
                {menu.tabs.map((tab) => {
                  const on = tab.name === menu.activeTab
                  return (
                    <Pressable
                      key={tab.name}
                      accessibilityRole="button"
                      accessibilityLabel={tab.label}
                      accessibilityState={{ selected: on }}
                      onPress={() => {
                        setListing(false)
                        menu.onTabChange(tab.name)
                      }}
                      style={({ pressed }) => [
                        styles.tab,
                        on && styles.tabOn,
                        pressed && pressable.pressed,
                      ]}
                    >
                      <Disc icon={tab.icon} size={size.rowMark} tone={on ? "onBrand" : "control"} />
                      <Text
                        variant="label"
                        tone={on ? "white" : "primary"}
                        maxFontSizeMultiplier={1.3}
                      >
                        {tab.label}
                      </Text>
                    </Pressable>
                  )
                })}
              </Animated.View>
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
              style={({ pressed }) => [styles.grid, pressed && pressable.pressed]}
            >
              <Icon
                name={listing ? "close" : "grid"}
                size={size.menuIcon}
                color={color.textPrimary}
              />
            </Pressable>
          </View>
          <View style={[styles.field, open && styles.focused, disabled && styles.off]}>
            <Icon name="search-field" size={20} color={open ? color.action : color.textSecondary} />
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
        </View>
      </Animated.View>
    </View>
  )
}

/**
 * How far the keyboard reaches up over the screen while the dock's field has focus, on the UI
 * thread, with the field's `focus` and `blur` to call. It follows the keyboard's own motion on iOS,
 * and catches up once the keyboard is up on Android, which says nothing sooner. iOS can tell of the
 * keyboard before the field's focus reaches JS, so `focus` lifts the dock to where it last went.
 * `end` is the screen's lower edge in the window.
 */
function useLift(end: number) {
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
    // A keyboard for another field moves nothing, but one going away always lets the dock down.
    const changed = (e: KeyboardEvent) => {
      const overlap = Math.max(0, end - e.endCoordinates.screenY)
      last.current = { overlap, duration: e.duration }
      if (overlap === 0 || focused.current) move(overlap, e.duration)
    }
    const subscriptions = ios
      ? [Keyboard.addListener("keyboardWillChangeFrame", changed)]
      : [
          Keyboard.addListener("keyboardDidShow", changed),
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
 * Keeps what `on` shows mounted while it fades out, and fades it in, rising by `rise`, as it comes.
 * `onGone` runs once what showed has faded out.
 */
function usePresence(on: boolean, reduce: boolean, rise = 0, onGone?: () => void) {
  const shown = useSharedValue(on ? 1 : 0)
  const [mounted, setMounted] = useState(on)
  if (on && !mounted) setMounted(true)
  const latest = useRef(onGone)
  useEffect(() => {
    latest.current = onGone
  })
  const wasOn = useRef(on)
  // `on` turned false and what showed has yet to fade out.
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
    shown.value = withTiming(
      on ? 1 : 0,
      { duration: reduce ? 0 : motion.search, easing: Easing.out(Easing.cubic) },
      (finished) => {
        if (finished && !on) runOnJS(gone)()
      },
    )
  }, [on, reduce])
  const style = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateY: (1 - shown.value) * rise }],
  }))
  return { mounted, style }
}

const useStyles = themedStyles(({ color, gradient, shadow }) => ({
  fade: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundImage: gradient.dockFade,
  },
  scrim: { backgroundColor: color.canvas, opacity: opacity.dockScrim },
  column: { ...StyleSheet.absoluteFill, justifyContent: "flex-end", gap: space[10] },
  card: {
    flexShrink: 1,
    padding: space[8],
    borderRadius: radius[24],
    backgroundColor: color.float,
    boxShadow: shadow.dock,
  },
  row: { flexDirection: "row", alignItems: "center", gap: space[10] },
  grid: {
    width: size.dock,
    height: size.dock,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.float,
    boxShadow: shadow.dock,
  },
  tabs: {
    position: "absolute",
    left: 0,
    bottom: size.dock + space[32],
    alignItems: "flex-start",
    gap: space[10],
  },
  tab: {
    minHeight: size.dockTab,
    flexDirection: "row",
    alignItems: "center",
    gap: space[10],
    paddingLeft: space[6],
    paddingRight: space[20],
    borderRadius: radius.full,
    backgroundColor: color.float,
    boxShadow: shadow.dock,
  },
  tabOn: { backgroundColor: color.action, backgroundImage: gradient.brand },
  field: {
    flex: 1,
    height: size.dock,
    flexDirection: "row",
    alignItems: "center",
    gap: space[10],
    paddingLeft: space[16],
    paddingRight: space[16],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.float,
    backgroundColor: color.float,
    boxShadow: shadow.dock,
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
