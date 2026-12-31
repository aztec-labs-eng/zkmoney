import { StyleSheet, View } from "react-native"
import { Icon, Text, usePalette } from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import { copy } from "./LinkReadyLine.copy"

/** Says a copied request link is ready, and for how much when it asks for an amount. */
export function LinkReadyLine({ amount }: { amount?: string }) {
  const { color } = usePalette()
  return (
    <View style={styles.line}>
      <Icon name="check" size={16} color={color.textSecondary} />
      <Text variant="caption" tone="secondary" style={styles.shrink}>
        <Text variant="captionBold">{copy.ready}</Text>
        {amount ? fill(copy.readyLine.amount, { amount }) : copy.readyLine.any}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  shrink: { flexShrink: 1 },
})
