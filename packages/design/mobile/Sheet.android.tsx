import { Host, ModalBottomSheet, RNHostView } from "@expo/ui/jetpack-compose"
import type { ReactNode } from "react"
import { ScrollView, StyleSheet, View } from "react-native"
import type { SheetProps } from "./Sheet"
import { useSheetContentHeight } from "./sheetHeight"
import { usePalette } from "./theme"
import { space } from "./tokens"

/**
 * The sheet on Android: Material's modal bottom sheet, which rises with the keyboard. A sheet
 * without `onClose` takes no swipe, back press or tap outside. Its `footer` stays in view below
 * the content, which scrolls above it.
 */
export function Sheet({ children, footer, onClose }: SheetProps) {
  const { color } = usePalette()
  const closable = !!onClose
  const maxHeight = useSheetContentHeight() - (closable ? DRAG_HANDLE : 0)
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
          <View style={{ maxHeight }}>
            <ScrollView
              style={styles.scroll}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={[
                styles.body,
                closable && styles.underHandle,
                !!footer && styles.overFooter,
              ]}
            >
              {children}
            </ScrollView>
            {footer && <View style={styles.footer}>{footer}</View>}
          </View>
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
  scroll: { flexGrow: 0, flexShrink: 1 },
  body: { gap: space[24], padding: space[16], paddingTop: space[24] },
  underHandle: { paddingTop: 0 },
  overFooter: { paddingBottom: 0 },
  footer: { gap: space[12], padding: space[16], paddingTop: space[24] },
})
