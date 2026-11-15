import { Image, StyleSheet, Text, View } from "react-native"
import { copy } from "./PaylinkInfoSheet.copy"
import { color, gradient, radius, space, type } from "./theme"
import { Button, Sheet, SheetHead } from "./ui"

/** The web wallet's `PaylinkInfoModal`: what a paylink is, in three steps. */
export function PaylinkInfoSheet({ onClose }: { onClose(): void }) {
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        title={copy.title}
        mark={<Image source={require("../assets/paylink-envelope.webp")} style={styles.envelope} />}
        onClose={onClose}
      />
      <Text style={styles.lead}>{copy.lead}</Text>
      <View style={styles.steps}>
        {copy.steps.map(([title, body], i) => (
          <View key={title} style={styles.step}>
            <View style={styles.bullet}>
              <Text style={styles.bulletText}>{i + 1}</Text>
            </View>
            <View style={styles.stepText}>
              <Text style={styles.stepTitle}>{title}</Text>
              <Text style={styles.stepBody}>{body}</Text>
            </View>
          </View>
        ))}
      </View>
      <View style={styles.gotIt}>
        <Button kind="secondary" label={copy.gotIt} onPress={onClose} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  envelope: { width: 120, height: 102 },
  lead: {
    ...type.body,
    alignSelf: "center",
    maxWidth: 306,
    color: color.textSecondary,
    textAlign: "center",
  },
  steps: { gap: space[16] },
  step: { flexDirection: "row", alignItems: "flex-start", gap: space[12] },
  bullet: {
    width: 24,
    height: 24,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundImage: gradient.brand,
  },
  bulletText: { ...type.caption, fontFamily: type.heading.fontFamily, color: color.white },
  stepText: { flex: 1, gap: 2 },
  stepTitle: { ...type.bodyBold, color: color.textPrimary },
  stepBody: { ...type.caption, color: color.textSecondary },
  gotIt: { alignSelf: "center", width: 168 },
})
