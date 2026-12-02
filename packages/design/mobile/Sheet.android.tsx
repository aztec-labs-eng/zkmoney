import { Host, ModalBottomSheet, RNHostView } from "@expo/ui/jetpack-compose"
import { useRef, type ReactNode } from "react"
import { Animated, StyleSheet } from "react-native"
import type { SheetProps } from "./Sheet"
import { useSheetContentHeight } from "./sheetHeight"
import { SheetScroll } from "./sheetScroll"
import { usePalette } from "./theme"
import { space } from "./tokens"

/**
 * The sheet on Android: Material's modal bottom sheet, which rises with the keyboard. A sheet
 * without `onClose` takes no swipe, back press or tap outside. Its head's back and close stay at its
 * top while the rest scrolls.
 */
export function Sheet({ children, onClose }: SheetProps) {
  const { color } = usePalette()
  const closable = !!onClose
  const maxHeight = useSheetContentHeight() - (closable ? DRAG_HANDLE : 0)
  const scroll = useRef({ scrolled: new Animated.Value(0), lift: 0 }).current
  return (
    <Host style={StyleSheet.absoluteFill} pointerEvents="none">
      <ModalBottomSheet
        onDismissRequest={() => onClose?.()}
        skipPartiallyExpanded
        showDragHandle={closable}
        sheetGesturesEnabled={closable}
        properties={{ shouldDismissOnBackPress: closable, shouldDismissOnClickOutside: closable }}
        containerColor={color.sheet}
        scrimColor={color.overlay}
      >
        <RNHostView matchContents={{ vertical: true }}>
          <Animated.ScrollView
            style={{ maxHeight }}
            keyboardShouldPersistTaps="handled"
            onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scroll.scrolled } } }], {
              useNativeDriver: true,
            })}
            scrollEventThrottle={16}
            contentContainerStyle={[styles.body, closable && styles.underHandle]}
          >
            <SheetScroll.Provider value={scroll}>{children}</SheetScroll.Provider>
          </Animated.ScrollView>
        </RNHostView>
      </ModalBottomSheet>
    </Host>
  )
}

/** Android closes a sheet the page takes down by itself. */
function Presence({ children }: { children?: ReactNode }) {
  return <>{children}</>
}

Sheet.Presence = Presence

/** Material's drag handle with its padding, over the content of a sheet that shows one. */
const DRAG_HANDLE = 48

const styles = StyleSheet.create({
  body: { gap: space[24], padding: space[16], paddingTop: space[24] },
  underHandle: { paddingTop: 0 },
})
