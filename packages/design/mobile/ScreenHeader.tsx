import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { RoundButton } from "./RoundButton"
import { Text } from "./Text"
import { space } from "./tokens"

/**
 * A page's head: a back button and the page's title beside it. `closes` puts a close button in the
 * back button's place, for a page that opens over the others, such as the scanner. `children` end the
 * head, such as a page's count and its action.
 */
export function ScreenHeader({
  title,
  backLabel,
  onBack,
  closes,
  children,
}: {
  title: string
  backLabel: string
  onBack(): void
  closes?: boolean
  children?: ReactNode
}) {
  return (
    <View style={styles.head}>
      <RoundButton icon={closes ? "close" : "chevron-left"} label={backLabel} onPress={onBack} />
      <Text variant="page" accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {children && <View style={styles.aside}>{children}</View>}
    </View>
  )
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space[16] },
  title: { flex: 1 },
  aside: { flexDirection: "row", alignItems: "center", gap: space[12] },
})
