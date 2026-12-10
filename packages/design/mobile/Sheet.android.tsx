import { Box, Host, ModalBottomSheet, RNHostView } from "@expo/ui/jetpack-compose"
import {
  background,
  clip,
  padding,
  semantics,
  Shapes,
  size,
} from "@expo/ui/jetpack-compose/modifiers"
import { useRef, type ReactNode } from "react"
import { Animated, StyleSheet, useWindowDimensions, type ScrollViewInstance } from "react-native"
import type { SheetProps } from "./Sheet"
import { copy } from "./Sheet.copy"
import { SHEET_TOP, useSheetContentHeight } from "./sheetHeight"
import { SheetEnd, SheetScroll, useScrollToEnd } from "./sheetScroll"
import { usePalette } from "./theme"
import { space } from "./tokens"

/**
 * The sheet on Android: Material's modal bottom sheet, which rises with the keyboard. A swipe down,
 * a back press and a tap outside close it, and a sheet without `onClose` takes none of them. Its
 * head's back stays at its top while the rest scrolls. What it holds can scroll it to its end with
 * `useSheetEnd`.
 */
export function Sheet({ children, onClose }: SheetProps) {
  const { color } = usePalette()
  const closable = !!onClose
  const maxHeight = useSheetContentHeight() - (closable ? DRAG_HANDLE : 0)
  // Yoga lays the content out once before Compose reports the sheet's width. Laid out with no width,
  // a row's `flex: 1` words, such as a Notice's line, keep the width of one line of them, since Yoga
  // keeps the flex basis it measured then. A sheet spans the window, up to Material's widest sheet.
  const width = Math.min(useWindowDimensions().width, SHEET_MAX_WIDTH)
  const scrolled = useRef(new Animated.Value(0)).current
  const scroll = useRef<ScrollViewInstance>(null)
  const toEnd = useScrollToEnd(scroll)
  return (
    <Host style={StyleSheet.absoluteFill} pointerEvents="none">
      <ModalBottomSheet
        onDismissRequest={() => onClose?.()}
        skipPartiallyExpanded
        showDragHandle={false}
        sheetGesturesEnabled={closable}
        properties={{ shouldDismissOnBackPress: closable, shouldDismissOnClickOutside: closable }}
        containerColor={color.sheet}
        scrimColor={color.overlay}
      >
        {closable && (
          <ModalBottomSheet.DragHandle>
            <Box
              modifiers={[
                padding(0, HANDLE_ABOVE, 0, 0),
                size(32, 4),
                clip(Shapes.RoundedCorner(2)),
                background(color.textMuted),
                semantics({ contentDescription: copy.dragHandle }),
              ]}
            />
          </ModalBottomSheet.DragHandle>
        )}
        <RNHostView matchContents={{ vertical: true }}>
          <Animated.ScrollView
            ref={scroll}
            style={{ maxHeight, width }}
            keyboardShouldPersistTaps="handled"
            onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrolled } } }], {
              useNativeDriver: true,
            })}
            scrollEventThrottle={16}
            contentContainerStyle={styles.body}
          >
            <SheetEnd.Provider value={toEnd}>
              <SheetScroll.Provider value={scrolled}>{children}</SheetScroll.Provider>
            </SheetEnd.Provider>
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

/** Material's widest modal bottom sheet, `BottomSheetDefaults.SheetMaxWidth`, which @expo/ui keeps. */
const SHEET_MAX_WIDTH = 640

/** Material's room above its drag handle, kept so the handle sits where Material puts it. */
const HANDLE_ABOVE = 22

/**
 * The drag handle with the room above it, over the content of a sheet that shows one. Without
 * Material's room below it, back can rise as close to it as it does on iOS.
 */
const DRAG_HANDLE = HANDLE_ABOVE + 4

const styles = StyleSheet.create({
  body: { gap: space[24], padding: space[16], paddingTop: SHEET_TOP },
})
