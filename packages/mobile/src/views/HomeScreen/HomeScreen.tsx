import type { ActivityItem, EngineAccount } from "@obsidion/mobile-engine/protocol"
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native"
import { Button, Icon, opacity, size, space, Text, type, usePalette } from "@obsidion/mobile-ds"
import { dollars, splitCents } from "../../logic/amount/amount"
import { HomeTransactions } from "../HomeTransactions/HomeTransactions"
import { copy } from "./HomeScreen.copy"

interface Props {
  account: EngineAccount
  /** The figure shows as dots, as the web wallet's eye hides it. */
  hidden: boolean
  onHide(hidden: boolean): void
  onReceive(): void
  onSend(): void
  onOpen(item: ActivityItem): void
  onViewAll(): void
}

/** The wallet page: the balance, Receive and Send, and the newest activity. */
export function HomeScreen({
  account,
  hidden,
  onHide,
  onReceive,
  onSend,
  onOpen,
  onViewAll,
}: Props) {
  const { color } = usePalette()
  const { balance } = account
  const figure = balance && dollars(balance.atomic, balance.decimals)
  const parts = figure && splitCents(figure)
  const incomplete = balance && !balance.complete
  return (
    <>
      <View style={styles.balance}>
        <View style={styles.label}>
          <Text variant="stage">{copy.wallet}</Text>
          <Text variant="stage" tone="secondary">
            {copy.currency}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={hidden ? copy.show : copy.hide}
            hitSlop={space[12]}
            onPress={() => onHide(!hidden)}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Icon
              name={hidden ? "eye-off" : "eye"}
              size={size.balanceEye}
              color={color.textSecondary}
            />
          </Pressable>
        </View>
        {/* One height for the spinner and the figure, so the page keeps it when the figure arrives. */}
        <View
          style={styles.figureBox}
          accessible
          accessibilityLabel={[
            copy.balance,
            hidden ? copy.hiddenSpoken : figure ?? copy.balanceLoading,
            incomplete && copy.incomplete,
          ]
            .filter(Boolean)
            .join(", ")}
          accessibilityState={{ busy: !balance?.complete }}
        >
          {hidden ? (
            <Text variant="heroFit" numberOfLines={1}>
              {copy.hidden}
            </Text>
          ) : parts ? (
            <Text variant="heroFit" adjustsFontSizeToFit numberOfLines={1}>
              {parts.whole}
              <Text variant="cents" tone="secondary">
                {parts.cents}
              </Text>
            </Text>
          ) : (
            <ActivityIndicator color={color.textPrimary} />
          )}
        </View>
        {incomplete && (
          <View style={styles.incomplete}>
            <ActivityIndicator size="small" color={color.textSecondary} />
            <Text variant="caption" tone="secondary" style={styles.incompleteLabel}>
              {copy.incomplete}
            </Text>
          </View>
        )}
      </View>
      <View style={styles.actions}>
        <View style={styles.action}>
          <Button icon="arrow-down-left-bold" title={copy.receive} onPress={onReceive} />
        </View>
        <View style={styles.action}>
          <Button
            buttonStyle="secondary"
            icon="arrow-up-right-bold"
            title={copy.send}
            onPress={onSend}
          />
        </View>
      </View>
      <HomeTransactions activity={account.activity} onOpen={onOpen} onViewAll={onViewAll} />
    </>
  )
}

const styles = StyleSheet.create({
  balance: { alignItems: "center", gap: space[12], paddingTop: space[8] },
  label: { flexDirection: "row", alignItems: "center", gap: space[6] },
  pressed: { opacity: opacity.pressed },
  figureBox: {
    minHeight: type.hero.lineHeight,
    justifyContent: "center",
    alignItems: "center",
  },
  incomplete: { flexDirection: "row", alignItems: "center", gap: space[8] },
  incompleteLabel: { flexShrink: 1 },
  actions: { flexDirection: "row", gap: space[16] },
  action: { flex: 1 },
})
