import type { IconName, TextTone } from "@obsidion/mobile-ds"
import type { ReactNode } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import {
  Card,
  CrossFade,
  Disc,
  Divider,
  GlyphShimmer,
  Icon,
  opacity,
  Shimmer,
  skeleton,
  SkeletonBlock,
  space,
  Text,
  usePalette,
} from "@obsidion/mobile-ds"
import { totalValue, type InvestAccount, type SavingsAccount } from "../../logic/accounts/accounts"
import { dollars, type Figure } from "../../logic/amount/amount"
import type { WalletAccount } from "../../logic/engineClient/engineClient"
import { BalanceHead, ReceiveSend } from "../BalanceHead/BalanceHead"
import type { BalancePage, BalancePager } from "../BalanceHead/BalanceHead"
import { copy } from "./AccountsScreen.copy"

interface Props {
  /** Absent on the way in: the page draws as skeletons until the account opens. */
  account?: WalletAccount
  /** The figures show as dots, as the web wallet's eye hides them. */
  hidden: boolean
  onHide(hidden: boolean): void
  /**
   * Under Receive and Send: where the way in stands, then a new account's setup card and a
   * payment's notice.
   */
  notice?: ReactNode
  /** Receive opens once the account does. */
  receive: boolean
  /** Send waits for the balance. */
  send: boolean
  onReceive(): void
  onSend(): void
  /** The tab bar's tabs, as dots under Total value. */
  pager: BalancePager
  /** Opens Wallet's tab. */
  onWallet(): void
  /** Savings, once the page reports it: its row shows under the Wallet's, and Total value adds it up. */
  savings?: SavingsAccount
  /** Opens Savings' tab. Without it, the Savings row is not a button. */
  onSavings?(): void
  /** Invest, once the page has an asset to show: its row shows under Savings', and Total value adds it up. */
  invest?: InvestAccount
  /** Opens Invest's tab. */
  onInvest?(): void
}

/** Accounts' head: Total value, which adds up every account. */
export function accountsHead(
  account: WalletAccount | undefined,
  savings: SavingsAccount | undefined,
  invest: InvestAccount | undefined,
): BalancePage {
  return {
    label: copy.total,
    spoken: copy.total,
    figure: totalValue(account?.balance, savings, invest),
  }
}

/**
 * The Accounts page, the tab bar's first: what every account holds together, Receive and Send, a
 * new account's setup card and a payment's notice, and the accounts, each with its figure, which
 * opens its tab.
 */
export function AccountsScreen({
  account,
  hidden,
  onHide,
  notice,
  receive,
  send,
  onReceive,
  onSend,
  pager,
  onWallet,
  savings,
  onSavings,
  invest,
  onInvest,
}: Props) {
  return (
    <>
      <BalanceHead hidden={hidden} onHide={onHide} pager={pager}>
        <ReceiveSend receive={receive} send={send} onReceive={onReceive} onSend={onSend} />
      </BalanceHead>
      {notice}
      <View style={styles.section}>
        <Text variant="section" accessibilityRole="header">
          {copy.accounts}
        </Text>
        <Card>
          <AccountLine
            icon="wallet"
            name={copy.wallet.name}
            note={copy.wallet.note}
            figure={account?.balance}
            hidden={hidden}
            onPress={onWallet}
          />
          {savings && (
            <>
              <Divider />
              <AccountLine
                icon="chart-line-up"
                name={copy.savings}
                note={savings.earning}
                noteTone="good"
                figure={savings.value}
                hidden={hidden}
                onPress={onSavings}
              />
            </>
          )}
          {invest && (
            <>
              <Divider />
              <AccountLine
                icon="coins"
                name={copy.invest}
                note={invest.note}
                figure={invest.value}
                hidden={hidden}
                onPress={onInvest}
              />
            </>
          )}
        </Card>
      </View>
    </>
  )
}

/**
 * An account on Accounts: its mark, its name over a note, and its figure, which opens its tab. The
 * figure shimmers while it can still climb, as the balance over it does.
 */
function AccountLine({
  icon,
  name,
  note,
  noteTone = "secondary",
  figure,
  hidden,
  onPress,
}: {
  icon: IconName
  name: string
  /** Absent until it is read. */
  note?: string
  noteTone?: TextTone
  /** Absent until it is read. */
  figure?: Figure
  hidden: boolean
  /** Without it, the row is not a button and has no chevron. */
  onPress?(): void
}) {
  const { color } = usePalette()
  const text = figure && dollars(figure.atomic, figure.decimals)
  const spoken = hidden ? copy.hiddenSpoken : text ?? copy.loading
  const incomplete = !!figure && !figure.complete
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={[name, note, spoken].filter(Boolean).join(", ")}
      accessibilityState={{ busy: !figure?.complete }}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [styles.line, pressed && styles.pressed]}
    >
      <Disc icon={icon} size={DISC} shape="tile" />
      <View style={styles.text}>
        <Text variant="label">{name}</Text>
        {note && (
          <Text variant="caption" tone={noteTone}>
            {note}
          </Text>
        )}
      </View>
      {hidden ? (
        <GlyphShimmer active={incomplete}>
          <Text variant="label">{copy.hidden}</Text>
        </GlyphShimmer>
      ) : (
        <CrossFade
          ready={!!text}
          placeholder={
            <Shimmer style={skeleton.amount}>
              <SkeletonBlock {...skeleton.amount} />
            </Shimmer>
          }
        >
          <GlyphShimmer active={incomplete}>
            <Text variant="label">{text}</Text>
          </GlyphShimmer>
        </CrossFade>
      )}
      {onPress && <Icon name="chevron-right" size={CHEVRON} color={color.textPrimary} />}
    </Pressable>
  )
}

/** Paper's account mark and chevron, in points. */
const DISC = 40
const CHEVRON = 16

const styles = StyleSheet.create({
  section: { gap: space[12] },
  line: { flexDirection: "row", alignItems: "center", gap: space[8], padding: space[16] },
  text: { flex: 1, gap: space[2], paddingHorizontal: space[8] },
  pressed: { opacity: opacity.pressed },
})
