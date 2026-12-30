import type { ActivityItem, EngineActivity } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import {
  ActivityRow,
  ActivityRowSkeleton,
  CrossFade,
  MoreButton,
  RowGroup,
  space,
  Text,
} from "@obsidion/mobile-ds"
import { settledItems } from "../../logic/activity/activity"
import type { PaymentRow } from "../../logic/payment/payment"
import { ActivityItemRow } from "../ActivityItemRow/ActivityItemRow"
import { copy } from "./HomeTransactions.copy"

/**
 * The wallet page's recent activity: its three newest rows under the section's title, which
 * cross-fade in where the skeleton rows stood once the page lists them. A payment the page has not
 * listed yet leads them, and opens its outcome once it failed.
 */
export function HomeTransactions({
  activity,
  payment,
  onOpen,
  onOpenPayment,
  onViewAll,
}: {
  activity?: EngineActivity
  /** The row of a payment Wallet carries, until the page lists its transfer. */
  payment?: PaymentRow
  onOpen(item: ActivityItem): void
  /** Opens the outcome of the payment Wallet carries, once it failed. */
  onOpenPayment?(): void
  onViewAll(): void
}) {
  const visible = settledItems(activity).slice(0, payment ? 2 : 3)
  const now = Date.now()
  return (
    <View style={styles.section}>
      <View style={styles.bar}>
        <Text variant="section" accessibilityRole="header">
          {copy.title}
        </Text>
        <MoreButton label={copy.viewAll} onPress={onViewAll} />
      </View>
      <CrossFade
        ready={!!activity?.complete}
        placeholder={
          <RowGroup>
            <ActivityRowSkeleton rows={3} />
          </RowGroup>
        }
      >
        {payment || visible.length > 0 ? (
          <RowGroup>
            {payment && <ActivityRow {...payment} onPress={onOpenPayment} />}
            {visible.map((item) => (
              <ActivityItemRow key={item.id} item={item} now={now} dated onOpen={onOpen} />
            ))}
          </RowGroup>
        ) : (
          <Text tone="secondary" align="center" style={styles.empty}>
            {copy.empty}
          </Text>
        )}
      </CrossFade>
    </View>
  )
}

const styles = StyleSheet.create({
  section: { gap: space[16] },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  empty: { paddingVertical: space[24] },
})
