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
import { StyleSheet, View } from "react-native"
import { usePalette } from "./theme"
import { space } from "./tokens"

export interface SheetProps {
  children: ReactNode
  /** Without it the sheet stays up until the page takes it down, as while a payment is sent. */
  onClose?(): void
}

interface Presence {
  /** False once the page took the sheet down, while iOS slides it away. */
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
  const presence = useContext(PresenceContext)
  const [round, setRound] = useState(0)
  useEffect(() => presence?.hold(), [presence])
  const modifiers = [
    frame({ maxWidth: Infinity, alignment: "topLeading" }),
    presentationDragIndicator(onClose ? "visible" : "hidden"),
    presentationBackground(color.sheet),
    ...(onClose ? [] : [interactiveDismissDisabled()]),
  ]
  return (
    <Host key={round} style={styles.host} pointerEvents="none">
      <BottomSheet
        isPresented={presence?.presented ?? true}
        onIsPresentedChange={(presented) => {
          if (!presented) onClose?.()
        }}
        onDismiss={() => {
          if (presence && !presence.presented) presence.dismissed()
          else setRound((count) => count + 1)
        }}
        fitToContents
      >
        <Group modifiers={modifiers}>
          <RNHostView matchContents={{ vertical: true }}>
            <View style={styles.body}>{children}</View>
          </RNHostView>
        </Group>
      </BottomSheet>
    </Host>
  )
}

/**
 * Where a page shows its sheet. iOS must keep a sheet in place until it has slid away: one taken
 * from under it stays on screen empty, and leaves iOS unable to present another. So a sheet the
 * page takes down, or swaps for another, stays until iOS has dismissed it, and the next one waits.
 * A sheet that renders no `Sheet`, or one swiped away while the page keeps it, cannot block the
 * next: the first ends at once, and the second rises again.
 */
function Presence({ children }: { children?: ReactNode }) {
  const [shown, setShown] = useState<ReactElement>()
  const [leaving, setLeaving] = useState(false)
  const [round, setRound] = useState(0)
  const held = useRef(0)
  const next = isValidElement(children) ? children : undefined
  if (!leaving) {
    if (next && (!shown || (next.type === shown.type && next.key === shown.key))) {
      if (next !== shown) setShown(next)
    } else if (shown) {
      setLeaving(true)
    }
  }
  const finish = useCallback(() => {
    setLeaving(false)
    setShown(undefined)
    setRound((count) => count + 1)
  }, [])
  const presence = useMemo<Presence>(
    () => ({
      presented: !leaving,
      hold: () => {
        held.current += 1
        return () => {
          held.current -= 1
          if (leaving && held.current === 0) finish()
        }
      },
      dismissed: finish,
    }),
    [leaving, finish],
  )
  useEffect(() => {
    if (leaving && held.current === 0) finish()
  }, [leaving, finish])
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
