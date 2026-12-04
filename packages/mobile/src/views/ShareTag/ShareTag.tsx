import { Pressable, StyleSheet, View } from "react-native"
import { Icon, opacity, radius, space, Text, usePalette } from "@obsidion/mobile-ds"
import { useCopy } from "../../hooks/useCopy"
import { copy } from "./ShareTag.copy"

/** The account's tag on a chip that copies `<tag>.zk.money`. */
export function ShareTag({ tag }: { tag: string }) {
  const { copied, copyText } = useCopy()
  const { color } = usePalette()
  return (
    <View style={styles.row}>
      <Text variant="caption" tone="secondary">
        {copy.orTag}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copy.copyTag}
        onPress={() => void copyText("tag", `${tag}${copy.tagDomain}`)}
        style={({ pressed }) => [styles.shrink, pressed && styles.pressed]}
      >
        <View style={[styles.chip, { backgroundColor: color.control, borderColor: color.divider }]}>
          <Text variant="captionMed" tone="secondary">
            <Text variant="captionBold">{tag}</Text>
            {copy.tagDomain}
          </Text>
          <Icon name={copied ? "check" : "copy"} size={16} color={color.textPrimary} />
        </View>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[12],
  },
  shrink: { flexShrink: 1 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    paddingVertical: 7,
    paddingLeft: space[10],
    paddingRight: space[8],
    borderRadius: radius[8],
    borderWidth: 1,
  },
  pressed: { opacity: opacity.pressed },
})
