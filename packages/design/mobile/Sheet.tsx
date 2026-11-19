import { BottomSheet, RNHostView } from "@expo/ui"
import { interactiveDismissDisabled } from "@expo/ui/swift-ui/modifiers"
import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { usePalette } from "./theme"
import { space } from "./tokens"

export interface SheetProps {
  children: ReactNode
  /** Without it the sheet stays up until the page takes it down, as while a payment is sent. */
  onClose?(): void
}

/**
 * A modal sheet over the screen: the web wallet's `Modal`, at the foot of a phone. It is the
 * system's own sheet, which keeps what it holds above the keyboard.
 */
export function Sheet({ children, onClose }: SheetProps) {
  const { color } = usePalette()
  return (
    <BottomSheet
      isPresented
      onDismiss={() => onClose?.()}
      showDragIndicator={!!onClose}
      containerColor={color.sheet}
      contentPadding={0}
      modifiers={onClose ? undefined : [interactiveDismissDisabled()]}
    >
      <RNHostView matchContents={{ vertical: true }}>
        <View style={styles.body}>{children}</View>
      </RNHostView>
    </BottomSheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: space[24], padding: space[16], paddingTop: space[24] },
})
