import { Pressable, StyleSheet, Text, View } from "react-native"
import { Icon } from "./icons"
import { copy } from "./SendScreen.copy"
import { color, radius, space, type } from "./theme"
import { Disc, pressable } from "./ui"

/** The Send page: a paylink, or someone the header's search finds. */
export function SendScreen({ onPaylink, onExplain }: { onPaylink(): void; onExplain(): void }) {
  return (
    <View style={styles.panel}>
      <Text style={styles.title} accessibilityRole="header">
        {copy.title}
      </Text>
      <View style={styles.paylink}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copy.paylink}
          accessibilityHint={copy.paylinkLine}
          onPress={onPaylink}
          style={({ pressed }) => [styles.option, pressed && pressable.pressed]}
        >
          <Disc icon="link" size={48} />
          <View style={styles.optionText}>
            <Text style={styles.optionTitle}>{copy.paylink}</Text>
            <Text style={styles.optionLine}>{copy.paylinkLine}</Text>
          </View>
          <Icon name="chevron-right" size={16} color={color.textSecondary} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={onExplain}
          style={({ pressed }) => [styles.howto, pressed && pressable.pressed]}
        >
          <Text style={styles.howtoLabel}>{copy.howto}</Text>
          <Text style={[styles.howtoLabel, styles.howtoCta]}>{copy.open}</Text>
        </Pressable>
      </View>
      <View style={styles.or}>
        <View style={styles.rule} />
        <Text style={styles.orLabel}>{copy.or}</Text>
        <View style={styles.rule} />
      </View>
      <View style={styles.recent}>
        <Text style={styles.recentLabel}>{copy.recent}</Text>
        <View style={styles.empty}>
          <Text style={styles.recentLabel}>{copy.empty}</Text>
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  panel: {
    flex: 1,
    gap: space[24],
    paddingHorizontal: space[16],
    paddingTop: space[24],
    paddingBottom: space[40],
    borderRadius: radius[16],
    borderWidth: 1,
    borderColor: color.glassRim,
    backgroundColor: color.glass,
  },
  title: { ...type.title, color: color.textPrimary, textAlign: "center" },
  paylink: { gap: space[12] },
  option: { flexDirection: "row", alignItems: "center", gap: space[8] },
  optionText: { flex: 1, gap: space[4] },
  optionTitle: { ...type.bodyBold, color: color.textPrimary },
  optionLine: { ...type.caption, color: color.textSecondary },
  howto: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[8],
    paddingVertical: space[8],
    paddingHorizontal: space[12],
    borderRadius: radius[8],
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: color.hintRim,
    backgroundColor: color.group,
  },
  howtoLabel: { ...type.fine, fontFamily: type.captionMed.fontFamily, color: color.textPrimary },
  howtoCta: {
    paddingVertical: 2,
    paddingHorizontal: space[12],
    borderRadius: radius.full,
    overflow: "hidden",
    backgroundColor: color.pill,
  },
  or: { flexDirection: "row", alignItems: "center", gap: space[24] },
  rule: { flex: 1, height: 1, backgroundColor: color.divider },
  orLabel: { ...type.bodyMed, color: color.textSecondary },
  recent: { gap: space[8] },
  recentLabel: { ...type.captionMed, color: color.textSecondary },
  empty: { minHeight: 72, justifyContent: "center" },
})
