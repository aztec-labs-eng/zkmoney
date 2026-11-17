import { StyleSheet, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Backdrop, BrandLockup, Button, color, space, Text } from "@obsidion/mobile-ds"
import { copy } from "./UpgradeNoticeScreen.copy"

interface Props {
  onOpen(): void
  onLogOut(): void
}

/** After a sign-in whose account is on a retired rollup: the web wallet upgrades it, and the app opens none. */
export function UpgradeNoticeScreen({ onOpen, onLogOut }: Props) {
  const insets = useSafeAreaInsets()
  return (
    <View style={styles.screen}>
      <Backdrop kind="landing" />
      <View style={[styles.corner, { top: insets.top + space[20] }]}>
        <BrandLockup />
      </View>
      <View style={[styles.center, { paddingBottom: insets.bottom }]}>
        <View style={styles.message}>
          <Text variant="title" align="center" accessibilityRole="header">
            {copy.title}
          </Text>
          <Text variant="lead" tone="secondary" align="center">
            {copy.body}
          </Text>
        </View>
        <View style={styles.actions}>
          <Button title={copy.open} onPress={onOpen} />
          <Button title={copy.logOut} buttonStyle="secondary" onPress={onLogOut} />
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.canvas, overflow: "hidden" },
  corner: { position: "absolute", left: space[16] },
  center: { flex: 1, justifyContent: "center", paddingHorizontal: space[16], gap: space[32] },
  message: { alignItems: "center", gap: space[12] },
  actions: { gap: space[16] },
})
