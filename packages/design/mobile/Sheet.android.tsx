import { Host, ModalBottomSheet, RNHostView } from "@expo/ui/jetpack-compose"
import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import type { SheetProps } from "./Sheet"
import { usePalette } from "./theme"
import { space } from "./tokens"

/**
 * The sheet on Android: Material's modal bottom sheet, which rises with the keyboard. A sheet
 * without `onClose` takes no swipe, back press or tap outside.
 */
export function Sheet({ children, onClose }: SheetProps) {
  const { color } = usePalette()
  const closable = !!onClose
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
          <View style={[styles.body, closable && styles.underHandle]}>{children}</View>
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

const styles = StyleSheet.create({
  body: { gap: space[24], padding: space[16], paddingTop: space[24] },
  underHandle: { paddingTop: 0 },
})
