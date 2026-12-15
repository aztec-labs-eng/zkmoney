import { BottomSheet, Group, Host, RNHostView } from "@expo/ui/swift-ui"
import {
  frame,
  interactiveDismissDisabled,
  presentationBackground,
  presentationDetents,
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
  StyleSheet,
  useWindowDimensions,
  type ScrollViewInstance,
} from "react-native"
import { SHEET_TOP, useSheetContentHeight } from "./sheetHeight"
import { NO_SHEET, settle, view, type PresenceState } from "./sheetPresence"
import { SheetScroll } from "./sheetScroll"
import { usePalette } from "./theme"
import { space } from "./tokens"

export interface SheetProps {
  children: ReactNode
  /** Without it the sheet stays up until the page takes it down, as while a payment is sent. */
  onClose?(): void
  /** The sheet has left the screen, so another view can be presented. */
  onDismissed?(): void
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
 * button is, as the keyboard comes up, and its head's back stays at its top. With `onClose`, a swipe
 * down, a tap on the dimmed page and VoiceOver's escape close it. Show it inside `Sheet.Presence`,
 * which keeps it on screen until iOS has dismissed it.
 */
export function Sheet({ children, onClose, onDismissed }: SheetProps) {
  const { color } = usePalette()
  const maxHeight = useSheetContentHeight()
  // Yoga learns the sheet's width only once SwiftUI reports it, and a sheet presented as the app
  // comes back lays its words out on one line until then. An iPhone sheet spans the window.
  const { width } = useWindowDimensions()
  const scroll = useRef<ScrollViewInstance>(null)
  // Yoga's height of the content, not SwiftUI's: a size SwiftUI measures shifts as the sheet is
  // dragged or resized, and a sheet sized from it jumps between heights or keeps a step's old one.
  const [contentHeight, setContentHeight] = useState(0)
  const height = Math.ceil(Math.min(contentHeight, maxHeight))
  const detent = height > 0 ? { height } : ("medium" as const)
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
    // Selection too: @expo/ui keeps the detent first selected until the selection changes.
    presentationDetents([detent], { selection: detent }),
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
          onDismissed?.()
        }}
      >
        <Group modifiers={modifiers}>
          <RNHostView matchContents={{ vertical: true }}>
            <Animated.ScrollView
              ref={scroll}
              style={{ maxHeight, width }}
              bounces={false}
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={(_, h) => setContentHeight(h)}
              onAccessibilityEscape={onClose}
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
  body: { gap: space[24], padding: space[16], paddingTop: SHEET_TOP },
})
