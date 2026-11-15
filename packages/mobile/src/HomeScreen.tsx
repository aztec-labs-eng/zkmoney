import type { EngineAccount } from "@obsidion/mobile-engine/protocol"
import { ActivityIndicator, StyleSheet, View } from "react-native"
import { dollars } from "./amount"
import { color, QuickAction, space, Text, type } from "./ds"
import { copy } from "./HomeScreen.copy"

interface Props {
  account: EngineAccount
  onReceive(): void
  onSend(): void
}

/** The home page: the balance, and the quick actions the app has. */
export function HomeScreen({ account, onReceive, onSend }: Props) {
  const { balance } = account
  const figure = balance && dollars(balance.atomic, balance.decimals)
  const incomplete = balance && !balance.complete
  return (
    <>
      <View
        style={styles.balance}
        accessible
        accessibilityLabel={[
          copy.balance,
          figure ?? copy.balanceLoading,
          incomplete && copy.incomplete,
        ]
          .filter(Boolean)
          .join(", ")}
        accessibilityState={{ busy: !balance?.complete }}
      >
        <Text variant="label" tone="secondary">
          {copy.balance}
        </Text>
        {/* One height for the spinner and the figure, so the page keeps it when the figure arrives. */}
        <View style={styles.figureBox}>
          {figure ? (
            <Text variant="heroFit" adjustsFontSizeToFit numberOfLines={1}>
              {figure}
            </Text>
          ) : (
            <ActivityIndicator color={color.textPrimary} />
          )}
        </View>
        {incomplete && (
          <View style={styles.incomplete}>
            <ActivityIndicator size="small" color={color.textSecondary} />
            <Text tone="secondary" style={styles.incompleteLabel}>
              {copy.incomplete}
            </Text>
          </View>
        )}
      </View>
      <View style={styles.actions}>
        <QuickAction icon="arrow-down" label={copy.receive} onPress={onReceive} />
        <QuickAction icon="send" label={copy.send} onPress={onSend} />
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  balance: { gap: space[8], marginTop: space[16] },
  figureBox: {
    minHeight: type.hero.lineHeight,
    justifyContent: "center",
    alignItems: "flex-start",
  },
  incomplete: { flexDirection: "row", alignItems: "center", gap: space[8] },
  incompleteLabel: { flexShrink: 1 },
  actions: { flexDirection: "row", gap: space[24] },
})
