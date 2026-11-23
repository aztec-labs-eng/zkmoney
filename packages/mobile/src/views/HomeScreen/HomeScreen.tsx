import type { ActivityItem, EngineAccount } from "@obsidion/mobile-engine/protocol"
import type { ReactNode } from "react"
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native"
import {
  BalanceSkeleton,
  Button,
  Card,
  CrossFade,
  Icon,
  opacity,
  size,
  space,
  Text,
  type,
  usePalette,
} from "@obsidion/mobile-ds"
import { splitCents } from "../../logic/amount/amount"
import { heroBalance } from "../../logic/balance/balance"
import type { PaymentRow } from "../../logic/payment/payment"
import { HomeTransactions } from "../HomeTransactions/HomeTransactions"
import { copy } from "./HomeScreen.copy"

interface Props {
  /** Absent on the way in: the page draws from a launch's first frame, before the account opens. */
  account?: EngineAccount
  /** Network fees are above what the ClaimFPC sponsors, so no payment goes through. */
  feesAboveCap: boolean
  /** The figure shows as dots, as the web wallet's eye hides it. */
  hidden: boolean
  onHide(hidden: boolean): void
  /** What the way in or a payment says, under Receive and Send. */
  notice?: ReactNode
  /** Receive opens once the account does. */
  receive: boolean
  /** Send waits for the balance. */
  send: boolean
  /** The row of a payment Wallet carries, until the page lists its transfer. */
  payment?: PaymentRow
  onReceive(): void
  onSend(): void
  onOpen(item: ActivityItem): void
  onViewAll(): void
}

/**
 * The wallet page: the balance, Receive and Send, and the newest activity. It draws as skeletons
 * until the account opens and reads them, and each skeleton cross-fades into what it stood for.
 */
export function HomeScreen({
  account,
  feesAboveCap,
  hidden,
  onHide,
  notice,
  receive,
  send,
  payment,
  onReceive,
  onSend,
  onOpen,
  onViewAll,
}: Props) {
  const { color } = usePalette()
  const { figure, incomplete } = heroBalance(account?.balance)
  const parts = figure && splitCents(figure)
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
        {/* One height for the skeleton and the figure, so the page keeps it when the figure arrives. */}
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
          accessibilityState={{ busy: !figure || incomplete }}
        >
          {hidden ? (
            <Text variant="heroFit" numberOfLines={1}>
              {copy.hidden}
            </Text>
          ) : (
            <CrossFade ready={!!parts} placeholder={<BalanceSkeleton />}>
              {parts && (
                <Text variant="heroFit" adjustsFontSizeToFit numberOfLines={1}>
                  {parts.whole}
                  <Text variant="cents" tone="secondary">
                    {parts.cents}
                  </Text>
                </Text>
              )}
            </CrossFade>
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
      {feesAboveCap && (
        <Card style={styles.notice} accessible accessibilityRole="alert">
          <Text variant="bodyBold" tone="warn">
            {copy.feesAboveCap.title}
          </Text>
          <Text variant="caption" tone="secondary">
            {copy.feesAboveCap.body}
          </Text>
        </Card>
      )}
      <View style={styles.actions}>
        <View style={styles.action}>
          <Button
            icon="arrow-down-left-bold"
            title={copy.receive}
            isDisabled={!receive}
            onPress={onReceive}
          />
        </View>
        <View style={styles.action}>
          <Button
            buttonStyle="secondary"
            icon="arrow-up-right-bold"
            title={copy.send}
            isDisabled={!send}
            onPress={onSend}
          />
        </View>
      </View>
      {notice}
      <HomeTransactions
        activity={account?.activity}
        payment={payment}
        onOpen={onOpen}
        onViewAll={onViewAll}
      />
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
  notice: { gap: space[4], padding: space[16] },
  actions: { flexDirection: "row", gap: space[16] },
  action: { flex: 1 },
})
