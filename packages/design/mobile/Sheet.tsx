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
  useState,
  type ReactElement,
  type ReactNode,
} from "react"
import { ScrollView, StyleSheet } from "react-native"
import { useSheetContentHeight } from "./sheetHeight"
import { usePalette } from "./theme"
import { space } from "./tokens"

export interface SheetProps {
  children: ReactNode
  /** Without it the sheet stays up until the page takes it down, as while a payment is sent. */
  onClose?(): void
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
 * system's own sheet, which keeps what it holds above the keyboard. Show it inside
 * `Sheet.Presence`, which keeps it on screen until iOS has dismissed it.
 */
export function Sheet({ children, onClose }: SheetProps) {
  const { color } = usePalette()
  const maxHeight = useSheetContentHeight()
  const presence = useContext(PresenceContext)
  const hold = presence?.hold
  useEffect(() => hold?.(), [hold])
  const presented = presence?.presented ?? true
  const modifiers = [
    frame({ maxWidth: Infinity, alignment: "topLeading" }),
    presentationDragIndicator(onClose ? "visible" : "hidden"),
    presentationBackground(color.sheet),
    ...(onClose ? [] : [interactiveDismissDisabled()]),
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
            <ScrollView
              style={{ maxHeight }}
              bounces={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.body}
            >
              {children}
            </ScrollView>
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
  const [shown, setShown] = useState<ReactElement>()
  const [closing, setClosing] = useState(false)
  const [gone, setGone] = useState(false)
  const [mounted, setMounted] = useState(0)
  const [round, setRound] = useState(0)
  const same = !!next && !!shown && next.type === shown.type && next.key === shown.key
  const leaving = !!shown && (closing || !same)
  if (leaving && (gone || mounted === 0)) {
    setShown(next)
    setClosing(false)
    setGone(false)
    setRound((count) => count + 1)
  } else if (leaving) {
    if (!closing) setClosing(true)
  } else if (next && next !== shown) {
    setShown(next)
  }
  const hold = useCallback(() => {
    setMounted((count) => count + 1)
    return () => setMounted((count) => count - 1)
  }, [])
  const dismissed = useCallback(() => setGone(true), [])
  const presented = !leaving && !gone
  const presence = useMemo<Presence>(
    () => ({ presented, hold, dismissed }),
    [presented, hold, dismissed],
  )
  return (
    <PresenceContext.Provider value={presence}>
      <Fragment key={round}>{leaving ? shown : next}</Fragment>
    </PresenceContext.Provider>
  )
}

Sheet.Presence = Presence

const styles = StyleSheet.create({
  host: { position: "absolute" },
  body: { gap: space[24], padding: space[16], paddingTop: space[24] },
})
