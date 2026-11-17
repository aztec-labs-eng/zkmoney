import { Image, StyleSheet, View } from "react-native"
import { art, Button, NumberedStepRow, Sheet, SheetHead, size, space, Text } from "@obsidion/mobile-ds"
import { copy } from "./PaylinkInfoSheet.copy"

/** The web wallet's `PaylinkInfoModal`: what a paylink is, in three steps. */
export function PaylinkInfoSheet({ onClose }: { onClose(): void }) {
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        title={copy.title}
        mark={
          <Image source={require("../../../assets/paylink-envelope.webp")} style={art.envelope} />
        }
        onClose={onClose}
      />
      <Text tone="secondary" align="center" style={styles.lead}>
        {copy.lead}
      </Text>
      <View style={styles.steps}>
        {copy.steps.map(([title, body], i) => (
          <NumberedStepRow key={title} index={i + 1} title={title} body={body} />
        ))}
      </View>
      <View style={styles.gotIt}>
        <Button buttonStyle="secondary" title={copy.gotIt} onPress={onClose} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  lead: { alignSelf: "center", maxWidth: size.readable },
  steps: { gap: space[16] },
  gotIt: { alignSelf: "center", width: size.compactButton },
})
