import { StyleSheet, View } from "react-native"
import { RoundButton } from "./RoundButton"
import { Text } from "./Text"
import { size } from "./tokens"

/** A page's head: a back button and the page's title, centered. */
export function ScreenHeader({
  title,
  backLabel,
  onBack,
}: {
  title: string
  backLabel: string
  onBack(): void
}) {
  return (
    <View style={styles.head}>
      <RoundButton icon="arrow-left" iconSize={18} label={backLabel} onPress={onBack} />
      <Text variant="title" accessibilityRole="header">
        {title}
      </Text>
      <View style={styles.spacer} />
    </View>
  )
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  spacer: { width: size.glassCircle },
})
