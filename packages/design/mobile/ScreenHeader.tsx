import { useContext, useLayoutEffect, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { Pin } from "./PinnedHead"
import { RoundButton } from "./RoundButton"
import { Text } from "./Text"
import { space } from "./tokens"

/**
 * A page's head: a back button and the page's title beside it. `closes` puts a close button in the
 * back button's place, for a page that opens over the others, such as the scanner. `children` end the
 * head, such as a page's count and its action. Inside a `PinnedHead` on iOS 26, the head stands over
 * the page in place of its flow, and its button is glass.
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
  const pin = useContext(Pin)
  const head = (
    <View style={styles.head}>
      <RoundButton
        icon={closes ? "close" : "chevron-left"}
        label={backLabel}
        glass={!!pin}
        onPress={onBack}
      />
      <Text variant="page" accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {children && <View style={styles.aside}>{children}</View>}
    </View>
  )
  useLayoutEffect(() => {
    if (!pin) return
    pin(head)
    return () => pin(undefined)
  })
  return pin ? null : head
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space[16] },
  title: { flex: 1 },
  aside: { flexDirection: "row", alignItems: "center", gap: space[12] },
})
