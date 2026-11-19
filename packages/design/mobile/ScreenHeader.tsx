import { StyleSheet, View } from "react-native"
import { RoundButton } from "./RoundButton"
import { Text } from "./Text"
import { space } from "./tokens"

/** A page's head: a back button and the page's title beside it. */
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
      <RoundButton icon="chevron-left" label={backLabel} onPress={onBack} />
      <Text variant="page" accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space[16] },
  title: { flex: 1 },
})
