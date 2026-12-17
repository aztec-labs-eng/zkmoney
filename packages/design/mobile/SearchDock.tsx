import { BlurView } from "expo-blur"
import { GlassContainer, GlassView, type GlassStyle } from "expo-glass-effect"
import {
  useEffect,
  useMemo,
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
  Settings,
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
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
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
const AnimatedBlur = Animated.createAnimatedComponent(BlurView)
const AnimatedGlass = Animated.createAnimatedComponent(GlassView)

/** How a motion runs: a timed curve, or a spring that may overshoot and settle. */
type Drive =
  | { timing: number; easing: readonly [number, number, number, number] }
  | { spring: { damping: number; stiffness: number; mass: number } }

/** A way the dock moves and draws its glass. Staging compares them; a long press on the grid picks one. */
export interface DockMotion {
  /** What the staging chooser calls it. */
  name: string
  drive: Drive
  /**
   * How the search's card comes: `fade` rises and fades in; `grow` grows out of the field; `page`
   * shows the results on the blurred page with no card; `slide` slides up out of the bar; `pop`
   * springs out of the field; `materialize` appears in place as the system's glass does.
   */
  panel: "fade" | "grow" | "page" | "slide" | "pop" | "materialize"
  /**
   * How the grid's menu comes: `rise` fades the stack in; `morph` grows one panel out of the grid;
   * `stagger` and `slide` bring the tabs up one after another, out of the grid or from behind the bar;
   * `pop` springs them out of the grid; `materialize` shows them in place.
   */
  menu: "rise" | "morph" | "stagger" | "slide" | "pop" | "materialize"
  /** The Liquid Glass the dock draws from iOS 26. Elsewhere, and with `none`, it keeps its solid fill. */
  glass: "none" | "regular" | "clear"
  /** One glass container holds the pieces, so a piece flows out of another as it parts from it. */
  shared: boolean
  /** What covers the page under the open search or menu: a blur of it, and its own color over that. */
  veil: { blur: number; dim: number }
  /** The dock follows the keyboard frame by frame on iOS, instead of on a curve set as it starts. */
  track: boolean
  /** The grid steps aside while the search is open, and a close button joins the field. */
  tuck: boolean
  /** Between one menu tab and the next, in ms. */
  stagger: number
}

/** The motions staging compares, by key: `today` is the dock as it shipped. */
export const DOCK_MOTIONS = {
  today: {
    name: "Today",
    drive: { timing: motion.search, easing: [0.33, 1, 0.68, 1] },
    panel: "fade",
    menu: "rise",
    glass: "none",
    shared: false,
    veil: { blur: 0, dim: opacity.dockScrim },
    track: false,
    tuck: false,
    stagger: 0,
  },
  liquid: {
    name: "Liquid",
    drive: { spring: { damping: 24, stiffness: 260, mass: 1 } },
    panel: "grow",
    menu: "morph",
    glass: "regular",
    shared: true,
    veil: { blur: 0, dim: 0.7 },
    track: true,
    tuck: false,
    stagger: 0,
  },
  system: {
    name: "System",
    drive: { timing: 340, easing: [0.25, 0.8, 0.25, 1] },
    panel: "page",
    menu: "stagger",
    glass: "regular",
    shared: false,
    veil: { blur: 90, dim: 0.55 },
    track: true,
    tuck: true,
    stagger: 35,
  },
  sheet: {
    name: "Sheet",
    drive: { timing: 380, easing: [0.32, 0.72, 0, 1] },
    panel: "slide",
    menu: "slide",
    glass: "regular",
    shared: false,
    veil: { blur: 30, dim: 0.35 },
    track: true,
    tuck: false,
    stagger: 40,
  },
  bounce: {
    name: "Bounce",
    drive: { spring: { damping: 15, stiffness: 230, mass: 1 } },
    panel: "pop",
    menu: "pop",
    glass: "clear",
    shared: true,
    veil: { blur: 0, dim: 0.75 },
    track: true,
    tuck: false,
    stagger: 45,
  },
  calm: {
    name: "Calm",
    drive: { timing: 300, easing: [0.42, 0, 0.58, 1] },
    panel: "materialize",
    menu: "materialize",
    glass: "regular",
    shared: false,
    veil: { blur: 50, dim: 0.45 },
    track: true,
    tuck: false,
    stagger: 0,
  },
} as const satisfies Record<string, DockMotion>

export type DockMotionKey = keyof typeof DOCK_MOTIONS

const MOTION_KEYS = Object.keys(DOCK_MOTIONS) as DockMotionKey[]
const MOTION_SETTING = "searchDockMotion"
const DEFAULT_MOTION: DockMotionKey = "liquid"

/** The motion staging last picked, kept on the phone on iOS. */
function useDockMotion(): [DockMotionKey, (key: DockMotionKey) => void] {
  const [key, setKey] = useState<DockMotionKey>(() => {
    const kept: unknown = ios ? Settings.get(MOTION_SETTING) : undefined
    return typeof kept === "string" && kept in DOCK_MOTIONS
      ? (kept as DockMotionKey)
      : DEFAULT_MOTION
  })
  return [
    key,
    (next) => {
      setKey(next)
      if (ios) Settings.set({ [MOTION_SETTING]: next })
    },
  ]
}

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
   * It passes `scroll`'s `onContentSizeChange` on, so the card grows and shrinks with what it holds.
   */
  children(scroll: SearchDockScroll): ReactNode
}

/** One row of the grid's menu: a tab, or in staging a motion. */
interface MenuItem {
  key: string
  label: string
  icon?: IconName
  letter?: string
  on: boolean
  onPress(): void
}

/**
 * The phone shell's bottom bar in place of the tab bar: a grid button and a search field that is
 * always at full width. The grid raises the tabs over the dimmed page, the open one in the action
 * fill, and turns into a cross that closes them, as a tap outside does. VoiceOver reads the grid
 * button by the tabs it lists, and the open one. The field is the search: focused, it rises with the
 * keyboard, the page dims under it, and what the search found shows on a card above it. From iOS 26
 * the dock is Liquid Glass. How it moves is one of `DOCK_MOTIONS`, which a long press on the grid
 * picks in staging. Everything comes at once when the phone asks for less motion.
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
  const [motionKey, setMotionKey] = useDockMotion()
  const spec: DockMotion = DOCK_MOTIONS[motionKey]
  const glass = liquidGlass && spec.glass !== "none"
  const glassStyle: GlassStyle = spec.glass === "clear" ? "clear" : "regular"
  const [listing, setListing] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const menuOpen = listing || choosing
  const { lift, focus, blur } = useLift(frame.y + frame.height, spec.track)
  const items: MenuItem[] = choosing
    ? MOTION_KEYS.map((key, index) => ({
        key,
        label: DOCK_MOTIONS[key].name,
        letter: String(index),
        on: key === motionKey,
        onPress: () => {
          setChoosing(false)
          setMotionKey(key)
        },
      }))
    : menu.tabs.map((tab) => ({
        key: tab.name,
        label: tab.label,
        icon: tab.icon,
        on: tab.name === menu.activeTab,
        onPress: () => {
          setListing(false)
          menu.onTabChange(tab.name)
        },
      }))
  const hold = spec.stagger * Math.max(0, items.length - 1)
  const veil = usePresence(open || menuOpen, reduce, spec.drive)
  const card = usePresence(open, reduce, spec.drive, 0, onClosed)
  const tabs = usePresence(menuOpen, reduce, spec.drive, hold)
  const modal = open || menuOpen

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
    setChoosing(false)
    if (open) onClose()
  }, [hidden])
  const dismiss = () => {
    setListing(false)
    setChoosing(false)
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
  const pad = useDerivedValue(() => Math.max(bottom, lift.value + space[8]), [bottom])
  const rest = useAnimatedStyle(() => ({ paddingBottom: pad.value }))

  // The card's height follows what it holds, on the motion's curve, no taller than the room above
  // the dock.
  const shown = useSharedValue(0)
  const scroll: SearchDockScroll = {
    onContentSizeChange(_, height) {
      const next = height + 2 * space[8]
      if (card.p.value === 0 || shown.value === 0) shown.value = next
      else shown.value = drive(next, spec.drive, reduce)
    },
  }
  useEffect(() => {
    if (!card.mounted) shown.value = 0
  }, [card.mounted])
  const room = useDerivedValue(
    () => frame.height - top - pad.value - size.dock - space[10],
    [frame.height, top],
  )
  const cardHeight = useDerivedValue(() => Math.max(0, Math.min(shown.value, room.value)))

  const activeLabel = menu.tabs.find((tab) => tab.name === menu.activeTab)?.label
  const Stack = spec.shared && glass ? GlassContainer : View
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
        <Veil p={veil.p} spec={spec} modal={modal} onPress={dismiss} glass={glass} />
      )}
      <Animated.View
        pointerEvents="box-none"
        style={[
          styles.column,
          { paddingTop: top, paddingLeft: sides.left, paddingRight: sides.right },
          rest,
        ]}
      >
        <Stack pointerEvents="box-none" style={styles.stack} spacing={space[8]}>
          {spec.panel === "fade" ? (
            card.mounted && (
              <FadeCard p={card.p} open={open}>
                {children(scroll)}
              </FadeCard>
            )
          ) : spec.panel === "page" ? (
            card.mounted && (
              <PageResults p={card.p} open={open}>
                {children(scroll)}
              </PageResults>
            )
          ) : (
            <>
              {card.mounted && (
                <CardShape
                  p={card.p}
                  open={open}
                  spec={spec}
                  glass={glass}
                  glassStyle={glassStyle}
                  height={cardHeight}
                />
              )}
              {card.mounted && (
                <CardBody p={card.p} open={open} spec={spec} height={cardHeight}>
                  {children(scroll)}
                </CardBody>
              )}
            </>
          )}
          <View pointerEvents="box-none" style={styles.row}>
            <Tuck p={card.p} on={spec.tuck} side="start" glass={glass}>
              {tabs.mounted &&
                (spec.menu === "morph" ? (
                  <MorphMenu
                    p={tabs.p}
                    listing={menuOpen}
                    items={items}
                    glass={glass}
                    glassStyle={glassStyle}
                  />
                ) : (
                  <PillMenu
                    p={tabs.p}
                    listing={menuOpen}
                    items={items}
                    spec={spec}
                    reduce={reduce}
                    glass={glass}
                    glassStyle={glassStyle}
                  />
                ))}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  menuOpen ? copy.close : menu.tabs.map((tab) => tab.label).join(", ")
                }
                accessibilityState={{ expanded: menuOpen }}
                accessibilityValue={activeLabel ? { text: activeLabel } : undefined}
                onPress={() => {
                  if (open) onClose()
                  if (choosing) setChoosing(false)
                  else setListing(!listing)
                }}
                onLongPress={() => {
                  if (open) onClose()
                  setListing(false)
                  setChoosing(true)
                }}
                style={({ pressed }) => pressed && !glass && pressable.pressed}
              >
                <Surface
                  glass={glass}
                  glassStyle={glassStyle}
                  interactive
                  style={[styles.grid, !glass && styles.lift]}
                >
                  {spec.panel === "fade" ? (
                    <Icon
                      name={menuOpen ? "close" : "grid"}
                      size={size.menuIcon}
                      color={color.textPrimary}
                    />
                  ) : (
                    <GridIcon p={tabs.p} />
                  )}
                </Surface>
              </Pressable>
            </Tuck>
            <Surface
              glass={glass}
              glassStyle={glassStyle}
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
                    setChoosing(false)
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
            {spec.tuck && (
              <Tuck p={card.p} on side="end" glass={glass}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={copy.close}
                  onPress={dismiss}
                  style={({ pressed }) => pressed && !glass && pressable.pressed}
                >
                  <Surface
                    glass={glass}
                    glassStyle={glassStyle}
                    interactive
                    style={[styles.grid, !glass && styles.lift]}
                  >
                    <Icon name="close" size={size.menuIcon} color={color.textPrimary} />
                  </Surface>
                </Pressable>
              </Tuck>
            )}
          </View>
        </Stack>
      </Animated.View>
    </View>
  )
}

/**
 * A spring's rest point, as a share of the energy it starts with: about 1% of its travel left.
 * Reanimated's default tail runs a second longer, and the field keeps its old query until it ends.
 */
const SPRING_REST = 1e-4

/** Animates a shared value to `to` on `by`, at once when the phone asks for less motion. */
function drive(
  to: number,
  by: Drive,
  reduce: boolean,
  done?: (finished?: boolean) => void,
): number {
  if (reduce) return withTiming(to, { duration: 0 }, done)
  if ("spring" in by) return withSpring(to, { ...by.spring, energyThreshold: SPRING_REST }, done)
  return withTiming(to, { duration: by.timing, easing: Easing.bezier(...by.easing) }, done)
}

/**
 * A piece of the dock: Liquid Glass with `glass`, else a plain fill. With `materialize`, the glass
 * comes and goes as the system's own does while `visible` turns on and off, since UIKit draws no
 * glass under a parent that fades.
 */
function Surface({
  glass,
  glassStyle,
  interactive,
  materialize,
  visible = true,
  style,
  children,
}: {
  glass: boolean
  glassStyle: GlassStyle
  interactive?: boolean
  materialize?: boolean
  visible?: boolean
  style?: ComponentProps<typeof Animated.View>["style"]
  children?: ReactNode
}) {
  const styles = useStyles()
  const [drawn, setDrawn] = useState(!materialize)
  useEffect(() => {
    if (!materialize) return
    const frame = requestAnimationFrame(() => setDrawn(visible))
    return () => cancelAnimationFrame(frame)
  }, [visible, materialize])
  const effect = useMemo(
    () =>
      materialize
        ? { style: drawn ? glassStyle : ("none" as const), animate: true, animationDuration: 0.35 }
        : glassStyle,
    [materialize, drawn, glassStyle],
  )
  if (!glass) return <Animated.View style={[styles.solid, style]}>{children}</Animated.View>
  return (
    <AnimatedGlass glassEffectStyle={effect} isInteractive={interactive} style={style}>
      {children}
    </AnimatedGlass>
  )
}

/** The page under the open search or menu: dimmed in its own color, and blurred first on iOS 26. */
function Veil({
  p,
  spec,
  modal,
  glass,
  onPress,
}: {
  p: SharedValue<number>
  spec: DockMotion
  modal: boolean
  glass: boolean
  onPress(): void
}) {
  const styles = useStyles()
  const blurred = ios && glass && spec.veil.blur > 0
  const dim = spec.veil.dim
  const tint = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, p.value)) * dim,
  }))
  // UIKit's blur draws nothing under a faded parent, so its strength is what changes.
  const strength = useAnimatedProps(() => ({
    intensity: interpolate(p.value, [0, 1], [0, spec.veil.blur], Extrapolation.CLAMP),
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

/** The card as it shipped: a solid card that rises and fades in over the dock. */
function FadeCard({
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
    opacity: p.value,
    transform: [{ translateY: (1 - p.value) * space[16] }],
  }))
  return (
    <Animated.View
      pointerEvents={open ? "auto" : "none"}
      style={[styles.card, styles.solid, styles.lift, style]}
    >
      {children}
    </Animated.View>
  )
}

/** The results on the page itself, under the top bar, with no card. */
function PageResults({
  p,
  open,
  children,
}: {
  p: SharedValue<number>
  open: boolean
  children: ReactNode
}) {
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(p.value, [0.2, 1], [0, 1], Extrapolation.CLAMP),
    transform: [{ translateY: (1 - p.value) * space[24] }],
  }))
  return (
    <Animated.View pointerEvents={open ? "box-none" : "none"} style={[{ flex: 1 }, style]}>
      {children}
    </Animated.View>
  )
}

/**
 * The card's surface, drawn apart from what it holds so its shape can move on its own: out of the
 * field, up from behind the bar, or springing from the field. Its place counts up from the bar's
 * lower edge, which holds still as the card's height changes.
 */
function CardShape({
  p,
  open,
  spec,
  glass,
  glassStyle,
  height,
}: {
  p: SharedValue<number>
  open: boolean
  spec: DockMotion
  glass: boolean
  glassStyle: GlassStyle
  height: SharedValue<number>
}) {
  const styles = useStyles()
  const panel = spec.panel
  const above = size.dock + space[10]
  const fades = !glass && (panel === "pop" || panel === "materialize")
  const shape = useAnimatedStyle(() => {
    const t = p.value
    const h = height.value
    if (panel === "grow")
      return {
        left: interpolate(t, [0, 1], [above, 0]),
        bottom: interpolate(t, [0, 1], [0, above]),
        height: interpolate(t, [0, 1], [size.dock, h]),
        borderRadius: interpolate(t, [0, 1], [size.dock / 2, radius[24]], Extrapolation.CLAMP),
      }
    if (panel === "slide")
      return {
        left: 0,
        bottom: above,
        height: h,
        transform: [{ translateY: (1 - t) * (h + space[10]) }],
      }
    if (panel === "pop")
      return {
        left: 0,
        bottom: above,
        height: h,
        opacity: fades ? interpolate(t, [0, 0.4], [0, 1], Extrapolation.CLAMP) : 1,
        transform: [
          { translateY: (1 - t) * (space[10] + size.dock / 2) },
          { scale: interpolate(t, [0, 1], [0.4, 1]) },
        ],
      }
    return {
      left: 0,
      bottom: above,
      height: h,
      opacity: fades ? Math.min(1, Math.max(0, t)) : 1,
      transform: [{ scale: interpolate(t, [0, 1], [0.97, 1]) }],
    }
  })
  const surface = (
    <Surface
      glass={glass}
      glassStyle={glassStyle}
      materialize={panel === "pop" || panel === "materialize"}
      visible={open}
      style={[
        styles.shape,
        !glass && styles.lift,
        panel === "pop" && styles.fromField,
        panel !== "grow" && styles.cardRadius,
        shape,
      ]}
    />
  )
  // The card slides up out of the bar: the clip ends at the bar's upper edge.
  return panel === "slide" ? (
    <View pointerEvents="none" style={styles.clip}>
      <View style={styles.clipInside}>{surface}</View>
    </View>
  ) : (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {surface}
    </View>
  )
}

/** What the card holds, over its shape, at the card's height. */
function CardBody({
  p,
  open,
  spec,
  height,
  children,
}: {
  p: SharedValue<number>
  open: boolean
  spec: DockMotion
  height: SharedValue<number>
  children: ReactNode
}) {
  const styles = useStyles()
  const panel = spec.panel
  const slot = useAnimatedStyle(() => ({ height: height.value }))
  const style = useAnimatedStyle(() => {
    const t = p.value
    if (panel === "grow")
      return {
        opacity: interpolate(t, [0.55, 1], [0, 1], Extrapolation.CLAMP),
        transform: [{ translateY: (1 - t) * space[12] }],
      }
    if (panel === "slide")
      return {
        opacity: interpolate(t, [0.35, 1], [0, 1], Extrapolation.CLAMP),
        transform: [{ translateY: (1 - t) * (height.value + space[10]) }],
      }
    if (panel === "pop")
      return {
        opacity: interpolate(t, [0.4, 1], [0, 1], Extrapolation.CLAMP),
        transform: [
          { translateY: (1 - t) * (space[10] + size.dock / 2) },
          { scale: interpolate(t, [0, 1], [0.4, 1]) },
        ],
      }
    return {
      opacity: Math.min(1, Math.max(0, t)),
      transform: [{ scale: interpolate(t, [0, 1], [0.97, 1]) }],
    }
  })
  return (
    <Animated.View
      pointerEvents={open ? "box-none" : "none"}
      style={[panel === "slide" && styles.clipped, slot]}
    >
      <Animated.View style={[styles.body, panel === "pop" && styles.fromField, style]}>
        {children}
      </Animated.View>
    </Animated.View>
  )
}

/**
 * The grid button and the menu it opens, or the close button beside the field. With `on`, it steps
 * aside as the search opens (`p`): the grid leaves the field all the width, and the close button
 * comes in at the field's end. Glass only shrinks, since UIKit draws none under a faded parent.
 */
function Tuck({
  p,
  on,
  side,
  glass,
  children,
}: {
  p: SharedValue<number>
  on: boolean
  side: "start" | "end"
  glass: boolean
  children: ReactNode
}) {
  const style = useAnimatedStyle(() => {
    if (!on) return {}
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

/** One row's mark and words, in a pill or in the morphing menu. */
function ItemInside({ item }: { item: MenuItem }) {
  return (
    <>
      <Disc
        icon={item.icon}
        letter={item.letter}
        size={size.rowMark}
        tone={item.on ? "onBrand" : "control"}
      />
      <Text variant="label" tone={item.on ? "white" : "primary"} maxFontSizeMultiplier={1.3}>
        {item.label}
      </Text>
    </>
  )
}

/** The menu as a stack of pills over the grid, each coming as the motion's `menu` says. */
function PillMenu({
  p,
  listing,
  items,
  spec,
  reduce,
  glass,
  glassStyle,
}: {
  p: SharedValue<number>
  listing: boolean
  items: MenuItem[]
  spec: DockMotion
  reduce: boolean
  glass: boolean
  glassStyle: GlassStyle
}) {
  const styles = useStyles()
  const kind = spec.menu
  const whole = useAnimatedStyle(() =>
    kind === "rise"
      ? { opacity: p.value, transform: [{ translateY: (1 - p.value) * space[16] }] }
      : {},
  )
  const pills = items.map((item, index) => (
    <Pill
      key={item.key}
      item={item}
      index={index}
      count={items.length}
      listing={listing}
      spec={spec}
      reduce={reduce}
      glass={glass}
      glassStyle={glassStyle}
    />
  ))
  if (kind === "slide")
    return (
      <View pointerEvents="box-none" style={styles.pillClip}>
        <View pointerEvents={listing ? "box-none" : "none"} style={styles.pillClipInside}>
          {pills}
        </View>
      </View>
    )
  return (
    <Animated.View pointerEvents={listing ? "box-none" : "none"} style={[styles.tabs, whole]}>
      {pills}
    </Animated.View>
  )
}

/** A tab's pill, on its own clock so the pills can follow one another. */
function Pill({
  item,
  index,
  count,
  listing,
  spec,
  reduce,
  glass,
  glassStyle,
}: {
  item: MenuItem
  index: number
  count: number
  listing: boolean
  spec: DockMotion
  reduce: boolean
  glass: boolean
  glassStyle: GlassStyle
}) {
  const styles = useStyles()
  const kind = spec.menu
  const t = useSharedValue(0)
  // How many pills sit under this one, down to the grid.
  const below = count - 1 - index
  useEffect(() => {
    const wait = listing ? below * spec.stagger : index * spec.stagger
    t.value = withDelay(reduce ? 0 : wait, drive(listing ? 1 : 0, spec.drive, reduce))
  }, [listing, reduce])
  const step = size.dockTab + space[10]
  // From the pill's middle down to the grid's middle.
  const drop = size.dock / 2 + space[32] + below * step + size.dockTab / 2
  // From where the pill rests to just under the bar's upper edge.
  const tucked = space[32] + below * step + size.dockTab
  const style = useAnimatedStyle(() => {
    const v = t.value
    if (kind === "stagger" || kind === "pop")
      return {
        opacity: glass ? 1 : interpolate(v, [0, 0.35], [0, 1], Extrapolation.CLAMP),
        transform: [
          { translateY: (1 - v) * drop },
          { scale: interpolate(v, [0, 1], [glass || kind === "pop" ? 0.2 : 0.5, 1]) },
        ],
      }
    if (kind === "slide") return { transform: [{ translateY: (1 - v) * tucked }] }
    if (kind === "materialize") return { opacity: glass ? 1 : Math.min(1, Math.max(0, v)) }
    return {}
  })
  const inside = useAnimatedStyle(() =>
    kind === "materialize" && glass ? { opacity: Math.min(1, Math.max(0, t.value)) } : {},
  )
  return (
    <Animated.View style={[styles.fromLeft, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={item.label}
        accessibilityState={{ selected: item.on }}
        onPress={item.onPress}
        style={({ pressed }) => pressed && !glass && pressable.pressed}
      >
        <Surface
          glass={glass}
          glassStyle={glassStyle}
          interactive
          materialize={kind === "materialize"}
          visible={listing}
          style={[styles.tab, !glass && styles.lift, item.on && styles.tabOn]}
        >
          <Animated.View style={[styles.tabInside, inside]}>
            <ItemInside item={item} />
          </Animated.View>
        </Surface>
      </Pressable>
    </Animated.View>
  )
}

/** The menu as one panel that grows out of the grid and back into it. */
function MorphMenu({
  p,
  listing,
  items,
  glass,
  glassStyle,
}: {
  p: SharedValue<number>
  listing: boolean
  items: MenuItem[]
  glass: boolean
  glassStyle: GlassStyle
}) {
  const styles = useStyles()
  const height = items.length * size.dockTab + (items.length - 1) * space[4] + 2 * space[8]
  const shape = useAnimatedStyle(() => {
    const t = p.value
    return {
      width: interpolate(t, [0, 1], [size.dock, MORPH_WIDTH]),
      height: interpolate(t, [0, 1], [size.dock, height]),
      bottom: interpolate(t, [0, 1], [0, size.dock + space[16]]),
      borderRadius: interpolate(
        t,
        [0, 1],
        [size.dock / 2, radius[24] + space[4]],
        Extrapolation.CLAMP,
      ),
    }
  })
  const rows = useAnimatedStyle(() => ({
    opacity: interpolate(p.value, [0.55, 1], [0, 1], Extrapolation.CLAMP),
    transform: [{ translateY: (1 - p.value) * space[12] }],
  }))
  return (
    <View pointerEvents="box-none" style={styles.morph}>
      <Surface
        glass={glass}
        glassStyle={glassStyle}
        style={[styles.morphShape, !glass && styles.lift, shape]}
      />
      <Animated.View
        pointerEvents={listing ? "box-none" : "none"}
        style={[styles.morphRows, { height, bottom: size.dock + space[16] }, rows]}
      >
        {items.map((item) => (
          <Pressable
            key={item.key}
            accessibilityRole="button"
            accessibilityLabel={item.label}
            accessibilityState={{ selected: item.on }}
            onPress={item.onPress}
            style={({ pressed }) => [
              styles.morphRow,
              item.on && styles.tabOn,
              pressed && pressable.pressed,
            ]}
          >
            <ItemInside item={item} />
          </Pressable>
        ))}
      </Animated.View>
    </View>
  )
}

/** The morphing menu's width once open. */
const MORPH_WIDTH = 216

/**
 * How far the keyboard reaches up over the screen while the dock's field has focus, on the UI
 * thread, with the field's `focus` and `blur` to call. With `track` on iOS it follows the keyboard's
 * frame each frame. Otherwise it eases on the keyboard's curve on iOS, and catches up once the
 * keyboard is up on Android, which says nothing sooner. iOS can tell of the keyboard before the
 * field's focus reaches JS, so `focus` lifts the dock to where it last went. `end` is the screen's
 * lower edge in the window.
 */
function useLift(end: number, track: boolean) {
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
    if (track && keyboard) return owner.value ? keyboard.height.value : 0
    return timed.lift.value
  }, [track])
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
 * Keeps what `on` shows mounted while it goes, and runs `p` to 1 as it comes and back to 0 as it
 * goes, on `by`. Going waits `hold` ms first. `onGone` runs once what showed has gone.
 */
function usePresence(on: boolean, reduce: boolean, by: Drive, hold = 0, onGone?: () => void) {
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
    const run = drive(on ? 1 : 0, by, reduce, (finished) => {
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
  column: { ...StyleSheet.absoluteFill },
  stack: { flex: 1, justifyContent: "flex-end", gap: space[10] },
  solid: { backgroundColor: color.float },
  lift: { boxShadow: shadow.dock },
  card: { flexShrink: 1, padding: space[8], borderRadius: radius[24] },
  cardRadius: { borderRadius: radius[24] },
  shape: { position: "absolute", right: 0 },
  fromField: { transformOrigin: "75% 100%" },
  clip: {
    position: "absolute",
    top: 0,
    bottom: size.dock,
    left: -space[24],
    right: -space[24],
    overflow: "hidden",
  },
  clipInside: { flex: 1, marginLeft: space[24], marginRight: space[24], marginBottom: -size.dock },
  clipped: { overflow: "hidden" },
  body: { flex: 1, padding: space[8] },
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
  pillClip: {
    position: "absolute",
    left: -space[24],
    bottom: size.dock,
    width: 320,
    height: 640,
    overflow: "hidden",
  },
  pillClipInside: {
    position: "absolute",
    left: space[24],
    bottom: space[32],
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
  morph: { position: "absolute", left: 0, bottom: 0, width: MORPH_WIDTH, height: 0 },
  morphShape: { position: "absolute", left: 0 },
  morphRows: {
    position: "absolute",
    left: 0,
    width: MORPH_WIDTH,
    padding: space[8],
    gap: space[4],
  },
  morphRow: {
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
