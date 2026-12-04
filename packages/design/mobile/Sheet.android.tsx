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
import { Animated, StyleSheet, useWindowDimensions } from "react-native"
import type { SheetProps } from "./Sheet"
import { copy } from "./Sheet.copy"
import { useSheetContentHeight } from "./sheetHeight"
import { SheetScroll } from "./sheetScroll"
import { usePalette } from "./theme"
import { space } from "./tokens"

/**
 * The sheet on Android: Material's modal bottom sheet, which rises with the keyboard. A sheet
 * without `onClose` takes no swipe, back press or tap outside. Its head's back and close stay at its
 * top while the rest scrolls. A `full` sheet holds content as tall as the screen allows, so the
 * sheet rises to just below the status bar.
 */
export function Sheet({ children, onClose, full }: SheetProps) {
  const { color } = usePalette()
  const closable = !!onClose
  const maxHeight = useSheetContentHeight(full) - (closable ? DRAG_HANDLE : 0)
  // Yoga lays the content out once before Compose reports the sheet's width. Laid out with no width,
  // a row's `flex: 1` words, such as a Notice's line, keep the width of one line of them, since Yoga
  // keeps the flex basis it measured then. A sheet spans the window, up to Material's widest sheet.
  const width = Math.min(useWindowDimensions().width, SHEET_MAX_WIDTH)
  const scrolled = useRef(new Animated.Value(0)).current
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
            style={full ? { height: maxHeight - FULL_GAP, width } : { maxHeight, width }}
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
 * Material's room below it, back and close can rise as close to it as they do on iOS.
 */
const DRAG_HANDLE = HANDLE_ABOVE + 4

/**
 * How far below the status bar a full sheet stops. Material's sheet opens on a spring that overshoots
 * where it rests, by about 13 points on a phone. An overshoot under the status bar makes Material pad
 * the sheet's head down, which moves where the sheet rests, so the sheet keeps settling and takes no
 * drag for seconds. This gap keeps the overshoot below the status bar.
 */
const FULL_GAP = space[24]

const styles = StyleSheet.create({
  body: { gap: space[24], padding: space[16], paddingTop: space[24] },
})
