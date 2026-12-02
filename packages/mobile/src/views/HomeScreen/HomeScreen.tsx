import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState, type ReactNode } from "react"
import { AppState, Pressable, StyleSheet, View } from "react-native"
import {
  BalanceSkeleton,
  Button,
  CrossFade,
  GlyphShimmer,
  Icon,
  opacity,
  size,
  space,
  Text,
  type,
  useHaptic,
  usePalette,
} from "@obsidion/mobile-ds"
import { arrivalsAfter, type Arrivals } from "../../logic/activity/activity"
import { dollars, splitCents } from "../../logic/amount/amount"
import type { PaymentRow } from "../../logic/payment/payment"
import { HomeTransactions } from "../HomeTransactions/HomeTransactions"
import { copy } from "./HomeScreen.copy"
import type { WalletAccount } from "../../logic/engineClient/engineClient"

interface Props {
  /** Absent on the way in: the page draws from a launch's first frame, before the account opens. */
  account?: WalletAccount
  /** The figure shows as dots, as the web wallet's eye hides it. */
  hidden: boolean
  onHide(hidden: boolean): void
  /** What the way in, a payment or the account's setup says, under Receive and Send. */
  notice?: ReactNode
  /** Receive opens once the account does. */
  receive: boolean
  /** No account yet, by the person's choice: the figure is $0, with a line on how to start. */
  guest?: boolean
  /** Send waits for the balance. */
  send: boolean
  /** The row of a payment Wallet carries, until the page lists its transfer. */
  payment?: PaymentRow
  /** Wallet is the page on screen, with no sheet, page or scanner over it. */
  open: boolean
  onReceive(): void
  onSend(): void
  onOpen(item: ActivityItem): void
  onViewAll(): void
}

/**
 * The wallet page: the balance, Receive and Send, and the newest activity. It draws as skeletons
 * until the account opens and reads them, and each skeleton cross-fades into what it stood for. A
 * guest's $0 carries a line on how to start; an account's, until its first money, the setup card in
 * `notice`.
 * While a deposit the chain holds may be missing from the balance, its figure shimmers, as the web
 * wallet's does, hidden or not.
 */
export function HomeScreen({
  account,
  hidden,
  onHide,
  notice,
  receive,
  guest,
  send,
  payment,
  open,
  onReceive,
  onSend,
  onOpen,
  onViewAll,
}: Props) {
  const { color } = usePalette()
  // Money received plays once a batch, and only while Wallet shows. Wallet starts watching when the
  // account's activity first lists, and again each time the app comes back from the background.
  const [since, setSince] = useState(Date.now)
  const listed = !!account?.activity?.complete
  useEffect(() => {
    if (listed) setSince(Date.now())
  }, [listed])
  useEffect(() => {
    let last = AppState.currentState
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active" && last === "background") setSince(Date.now())
      last = state
    })
    return () => listener.remove()
  }, [])
  const [arrivals, setArrivals] = useState<Arrivals>({ batches: 0 })
  const next = arrivalsAfter(arrivals, account?.activity, since)
  if (next !== arrivals) setArrivals(next)
  useHaptic(next.batches ? String(next.batches) : undefined, open ? "success" : undefined)
  const balance = account?.balance
  const figure = balance ? dollars(balance.atomic, balance.decimals) : guest ? dollars("0", 0) : undefined
  const parts = figure && splitCents(figure)
  const incomplete = !!balance && !balance.complete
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
          accessibilityLabel={`${copy.balance}, ${
            hidden ? copy.hiddenSpoken : figure ?? copy.balanceLoading
          }`}
          accessibilityState={{ busy: !balance?.complete }}
        >
          {hidden ? (
            <GlyphShimmer active={incomplete}>
              <Text variant="heroFit" numberOfLines={1}>
                {copy.hidden}
              </Text>
            </GlyphShimmer>
          ) : (
            <CrossFade ready={!!parts} placeholder={<BalanceSkeleton />}>
              {parts && (
                <GlyphShimmer active={incomplete}>
                  <Text variant="heroFit" adjustsFontSizeToFit numberOfLines={1}>
                    {parts.whole}
                    <Text variant="cents" tone="secondary">
                      {parts.cents}
                    </Text>
                  </Text>
                </GlyphShimmer>
              )}
            </CrossFade>
          )}
        </View>
        {guest && (
          <Text variant="caption" tone="secondary" align="center">
            {copy.start}
          </Text>
        )}
      </View>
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
  actions: { flexDirection: "row", gap: space[16] },
  action: { flex: 1 },
})
