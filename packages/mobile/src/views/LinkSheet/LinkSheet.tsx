import { StyleSheet, View } from "react-native"
import { Button, Disc, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import { copy } from "./LinkSheet.copy"

interface Props {
  /** What the link asks of the app. */
  feature: "request" | "connect"
  /** Hands the link to the phone's browser, where the web wallet finishes it. */
  onOpenInBrowser(): void
  onClose(): void
}

/**
 * A request or connect link the phone opened the app with, which the app can't finish yet: the
 * scanner's words for it, and the browser, where the web wallet can.
 */
export function LinkSheet({ feature, onOpenInBrowser, onClose }: Props) {
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        mark={<Disc icon="link" tone="control" size={size.sheetAvatar} />}
        title={copy.title}
        subtitle={copy[feature]}
        onClose={onClose}
      />
      <View style={styles.actions}>
        <Button title={copy.openInBrowser} onPress={onOpenInBrowser} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({ actions: { gap: space[12] } })
