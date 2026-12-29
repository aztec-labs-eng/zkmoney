import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import type { ReactNode } from "react"
import { useMoneyReceivedHaptic } from "../../hooks/useMoneyReceivedHaptic"
import type { PaymentRow } from "../../logic/payment/payment"
import { BalanceHead, ReceiveSend } from "../BalanceHead/BalanceHead"
import type { BalancePage, BalancePager } from "../BalanceHead/BalanceHead"
import { HomeTransactions } from "../HomeTransactions/HomeTransactions"
import { copy } from "./HomeScreen.copy"
import type { WalletAccount } from "../../logic/engineClient/engineClient"

interface Props {
  /** Absent on the way in: the page draws as skeletons until the account opens. */
  account?: WalletAccount
  /** The figure shows as dots, as the web wallet's eye hides it. */
  hidden: boolean
  onHide(hidden: boolean): void
  /** What the way in, a payment, the demo or high network fees say, under Receive and Send. */
  notice?: ReactNode
  /** What takes the balance's and its buttons' place while the account's @tag registers. */
  hold?: ReactNode
  /** Receive opens once the account does. */
  receive: boolean
  /** Send waits for the balance. */
  send: boolean
  /** The row of a payment Wallet carries, until the page lists its transfer. */
  payment?: PaymentRow
  /** Wallet is the page on screen, with no sheet, page or scanner over it. */
  open: boolean
  onReceive(): void
  onSend(): void
  onOpen(item: ActivityItem): void
  onOpenPayment?(): void
  onViewAll(): void
  /** The tab bar's tabs, as dots under the balance. */
  pager: BalancePager
}

/** Wallet's head: the wallet's balance. */
export function walletHead(account: WalletAccount | undefined): BalancePage {
  return { label: copy.wallet, spoken: copy.balance, figure: account?.balance }
}

/**
 * The wallet page: the balance, Receive and Send, and the newest activity. It draws as skeletons
 * until the account opens and reads them, and each skeleton cross-fades into what it stood for.
 * `notice` holds the way in's and the payments' notices, and `hold` the steps that replace the
 * balance and its buttons while the account's @tag registers.
 * While a deposit the chain holds may be missing from the balance, its figure shimmers, as the web
 * wallet's does, hidden or not.
 */
export function HomeScreen({
  account,
  hidden,
  onHide,
  notice,
  hold,
  receive,
  send,
  payment,
  open,
  onReceive,
  onSend,
  onOpen,
  onOpenPayment,
  onViewAll,
  pager,
}: Props) {
  useMoneyReceivedHaptic(account?.activity, open)
  return (
    <>
      {hold ?? (
        <BalanceHead hidden={hidden} onHide={onHide} pager={pager}>
          <ReceiveSend receive={receive} send={send} onReceive={onReceive} onSend={onSend} />
        </BalanceHead>
      )}
      {notice}
      <HomeTransactions
        activity={account?.activity}
        payment={payment}
        onOpen={onOpen}
        onOpenPayment={onOpenPayment}
        onViewAll={onViewAll}
      />
    </>
  )
}
