import type { ActivityItem, EngineAccount } from "@obsidion/mobile-engine/protocol"
import { ActivityIndicator, StyleSheet, View } from "react-native"
import { Card, color, QuickAction, space, Text, type } from "@obsidion/mobile-ds"
import { heroBalance } from "../../logic/balance/balance"
import { HomeTransactions } from "../HomeTransactions/HomeTransactions"
import { copy } from "./HomeScreen.copy"

interface Props {
  account: EngineAccount
  /** Network fees are above what the ClaimFPC sponsors, so no payment goes through. */
  feesAboveCap: boolean
  onReceive(): void
  onSend(): void
  onDeposit(): void
  onOpen(item: ActivityItem): void
  onViewAll(): void
}

/** The home page: the balance, the quick actions the app has, and the newest activity. */
export function HomeScreen({
  account,
  feesAboveCap,
  onReceive,
  onSend,
  onDeposit,
  onOpen,
  onViewAll,
}: Props) {
  const { figure, incomplete } = heroBalance(account.balance)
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
        accessibilityState={{ busy: !figure || incomplete }}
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
      {feesAboveCap && (
        <Card tone="surface" style={styles.notice} accessible accessibilityRole="alert">
          <Text variant="bodyBold" tone="warn">
            {copy.feesAboveCap.title}
          </Text>
          <Text variant="caption" tone="secondary">
            {copy.feesAboveCap.body}
          </Text>
        </Card>
      )}
      <View style={styles.actions}>
        <QuickAction icon="arrow-down" label={copy.receive} onPress={onReceive} />
        <QuickAction icon="send" label={copy.send} onPress={onSend} />
        <QuickAction icon="arrow-down-circle" label={copy.deposit} onPress={onDeposit} />
      </View>
      <HomeTransactions activity={account.activity} onOpen={onOpen} onViewAll={onViewAll} />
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
  notice: { gap: space[4], padding: space[16] },
  actions: { flexDirection: "row", gap: space[24] },
})
