import { BottomSheet, Group, Host, RNHostView } from "@expo/ui/swift-ui"
import {
  frame,
  interactiveDismissDisabled,
  presentationBackground,
  presentationDragIndicator,
} from "@expo/ui/swift-ui/modifiers"
import {
  createContext,
  Fragment,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react"
import {
  Animated,
  Keyboard,
  Modal,
  StyleSheet,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from "react-native"
import { ScrollEdgeEffect } from "@obsidion/scroll-edge-effect"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { liquidGlass } from "./Glass"
import { useSheetContentHeight } from "./sheetHeight"
import { NO_SHEET, settle, view, type PresenceState } from "./sheetPresence"
import { SheetScroll, SheetTop } from "./sheetScroll"
import { pullCloses } from "./swipeDismiss"
import { usePalette } from "./theme"
import { layout, motion, space } from "./tokens"

export interface SheetProps {
  children: ReactNode
  /** Without it the sheet stays up until the page takes it down, as while a payment is sent. */
  onClose?(): void
  /**
   * Fills the screen, for a sheet that lists rows it doesn't count itself, such as Add money's
   * tokens, which run taller than a sheet over the page should be. A sheet keeps its mode while it
   * is open, so one whose list loads or filters never moves between the two.
   */
  full?: boolean
}

interface Presence {
  /** False once the page took the sheet down, or iOS dismissed it. */
  presented: boolean
  /** Says a sheet is mounted. The function it returns says the sheet unmounted. */
  hold(): () => void
  /** iOS has dismissed the sheet. */
  dismissed(): void
}

const PresenceContext = createContext<Presence | undefined>(undefined)

/**
 * A modal sheet over the screen: the web wallet's `Modal`, at the foot of a phone. It is the
 * system's own sheet, which keeps what it holds above the keyboard. Where the keyboard leaves too
 * little room for all of it, as on iPhone Duo's folded display, it scrolls to its end, where its main
 * button is, as the keyboard comes up, and its head's back and close stay at its top. A `full` sheet
 * fills the screen instead. Show it inside `Sheet.Presence`, which keeps it on screen until iOS has
 * dismissed it.
 */
export function Sheet({ full, ...props }: SheetProps) {
  return full ? <FullSheet {...props} /> : <OverSheet {...props} />
}

/** The sheet over the page, sized to what it holds. */
function OverSheet({ children, onClose }: SheetProps) {
  const { color } = usePalette()
  const maxHeight = useSheetContentHeight()
  // Yoga learns the sheet's width only once SwiftUI reports it, and a sheet presented as the app
  // comes back lays its words out on one line until then. An iPhone sheet spans the window.
  const { width } = useWindowDimensions()
  const scroll = useRef<ScrollViewInstance>(null)
  const scrolled = useRef(new Animated.Value(0)).current
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", () => scroll.current?.scrollToEnd())
    return () => shown.remove()
  }, [])
  const presence = useContext(PresenceContext)
  const hold = presence?.hold
  useEffect(() => hold?.(), [hold])
  const presented = presence?.presented ?? true
  // One list with or without onClose: a list that changes length makes SwiftUI rebuild the sheet's
  // content, and @expo/ui's RNHostView then loses its touch handler.
  const modifiers = [
    frame({ maxWidth: Infinity, alignment: "topLeading" }),
    presentationDragIndicator(onClose ? "visible" : "hidden"),
    presentationBackground(color.sheet),
    interactiveDismissDisabled(!onClose),
  ]
  return (
    <Host style={styles.host} pointerEvents="none">
      <BottomSheet
        isPresented={presented}
        onIsPresentedChange={(next) => {
          if (!next) onClose?.()
        }}
        onDismiss={() => {
          if (presented) onClose?.()
          presence?.dismissed()
        }}
        fitToContents
      >
        <Group modifiers={modifiers}>
          <RNHostView matchContents={{ vertical: true }}>
            <Animated.ScrollView
              ref={scroll}
              style={{ maxHeight, width }}
              bounces={false}
              keyboardShouldPersistTaps="handled"
              onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrolled } } }], {
                useNativeDriver: true,
              })}
              scrollEventThrottle={16}
              contentContainerStyle={styles.body}
            >
              <SheetScroll.Provider value={scrolled}>{children}</SheetScroll.Provider>
            </Animated.ScrollView>
          </RNHostView>
        </Group>
      </BottomSheet>
    </Host>
  )
}

/**
 * A sheet that fills the screen. iOS's own sheet stops short of the status bar, with the page
 * showing above it, so this one is a modal over the whole screen that slides up as a sheet does. Its
 * head stands below the status bar, and from iOS 26 what scrolls under the status bar blurs and fades
 * there, in UIKit's scroll edge effect. Pulled down past the top of its content, the whole sheet
 * follows, with the dimmed page showing behind it, and let go far or fast enough it closes, as a
 * swipe closes iOS's sheet. VoiceOver's escape gesture closes it too. The pull is the scroll view's
 * own bounce, so it works wherever the drag starts.
 */
function FullSheet({ children, onClose }: SheetProps) {
  const { color } = usePalette()
  const insets = useSafeAreaInsets()
  const { height } = useWindowDimensions()
  const scroll = useRef<ScrollViewInstance>(null)
  const scrolled = useRef(new Animated.Value(0)).current
  const drag = useRef(new Animated.Value(0)).current
  const [swiped, setSwiped] = useState(false)
  const presence = useContext(PresenceContext)
  const hold = presence?.hold
  useEffect(() => hold?.(), [hold])
  const presented = presence?.presented ?? true
  const moves = useMemo(() => {
    const pull = scrolled.interpolate({
      inputRange: [-1, 0],
      outputRange: [1, 0],
      extrapolateRight: "clamp",
    })
    const down = Animated.add(pull, drag)
    return {
      down,
      // The content already moves down by the pull inside its scroll view.
      back: Animated.multiply(pull, -1),
      dim: down.interpolate({ inputRange: [0, height], outputRange: [1, 0], extrapolate: "clamp" }),
    }
  }, [scrolled, drag, height])
  const letGo = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!onClose || !pullCloses(nativeEvent.contentOffset.y, nativeEvent.velocity?.y ?? 0, height)) {
      return
    }
    Keyboard.dismiss()
    Animated.timing(drag, { toValue: height, duration: motion.sheetDrag, useNativeDriver: true })
      .start(({ finished }) => finished && setSwiped(true))
  }
  const room = insets.top + layout.topBarInset
  const top = useMemo(() => ({ room, lift: 0 }), [room])
  return (
    <Modal
      visible={presented && !swiped}
      transparent
      animationType={swiped ? "none" : "slide"}
      onDismiss={() => {
        if (presented) onClose?.()
        presence?.dismissed()
      }}
    >
      <Animated.View
        style={[StyleSheet.absoluteFill, { backgroundColor: color.overlay, opacity: moves.dim }]}
      />
      <Animated.View
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
        style={[
          styles.full,
          { backgroundColor: color.sheet, transform: [{ translateY: moves.down }] },
        ]}
      >
        <Animated.ScrollView
          ref={scroll}
          style={{ transform: [{ translateY: moves.back }] }}
          bounces={!!onClose}
          alwaysBounceVertical={!!onClose}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrolled } } }], {
            useNativeDriver: true,
          })}
          onScrollEndDrag={letGo}
          scrollEventThrottle={16}
          contentContainerStyle={[
            styles.body,
            { paddingTop: room, paddingBottom: insets.bottom + space[16] },
          ]}
        >
          <SheetScroll.Provider value={scrolled}>
            <SheetTop.Provider value={top}>{children}</SheetTop.Provider>
          </SheetScroll.Provider>
        </Animated.ScrollView>
        {liquidGlass && (
          <ScrollEdgeEffect scrollView={scroll} style={[styles.statusBar, { height: insets.top }]} />
        )}
      </Animated.View>
    </Modal>
  )
}

/**
 * Where a page shows its sheet. iOS must keep a sheet in place until it has slid away: one taken
 * from under it stays on screen empty, and leaves iOS unable to present another. So a sheet the
 * page takes down, or swaps for another, stays until iOS has dismissed it, and the next one waits,
 * even one like it, for a sheet of its own. A sheet swiped away stays down until the page takes it
 * away, whichever of the two comes first, and its dismissal alone closes it: on a phone, the page
 * taking it down can reach iOS first and silence the swipe. One that renders no `Sheet` holds
 * nothing back.
 */
function Presence({ children }: { children?: ReactNode }) {
  const next = isValidElement(children) ? children : undefined
  const [state, setState] = useState<PresenceState<ReactElement>>(NO_SHEET)
  const settled = settle(state, next)
  if (settled !== state) setState(settled)
  const { element, presented } = view(settled, next)
  const hold = useCallback(() => {
    setState((current) => ({ ...current, mounted: current.mounted + 1 }))
    return () => setState((current) => ({ ...current, mounted: current.mounted - 1 }))
  }, [])
  const dismissed = useCallback(() => setState((current) => ({ ...current, gone: true })), [])
  const presence = useMemo<Presence>(
    () => ({ presented, hold, dismissed }),
    [presented, hold, dismissed],
  )
  return (
    <PresenceContext.Provider value={presence}>
      <Fragment key={settled.round}>{element}</Fragment>
    </PresenceContext.Provider>
  )
}

Sheet.Presence = Presence

const styles = StyleSheet.create({
  host: { position: "absolute" },
  body: { gap: space[24], padding: space[16], paddingTop: space[24] },
  full: { flex: 1 },
  statusBar: { position: "absolute", top: 0, left: 0, right: 0 },
})
