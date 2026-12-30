import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import type { ReactNode } from "react"
import { useMoneyReceivedHaptic } from "../../hooks/useMoneyReceivedHaptic"
import type { PaymentRow } from "../../logic/payment/payment"
import { BalanceHead, ReceiveSend } from "../BalanceHead/BalanceHead"
import type { BalancePage, BalancePager } from "../BalanceHead/BalanceHead"
import { EntryCards } from "../EntryCards/EntryCards"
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
  /** Opens the open requests or paylinks, from their cards. */
  onOpenList(list: "openRequests" | "openPaylinks"): void
  /** The tab bar's tabs, as dots under the balance. */
  pager: BalancePager
}

/** Wallet's head: the wallet's balance. */
export function walletHead(account: WalletAccount | undefined): BalancePage {
  return { label: copy.wallet, spoken: copy.balance, figure: account?.balance }
}

/**
 * The wallet page: the balance, Receive and Send, the newest activity, and the ways in to Requests
 * and Paylinks, which hold what that activity leaves out until it settles. It draws as skeletons
 * until the account opens and reads them, and each skeleton cross-fades into what it stood for.
 * `notice` holds the way in's and the payments' notices.
 * While a deposit the chain holds may be missing from the balance, its figure shimmers, as the web
 * wallet's does, hidden or not.
 */
export function HomeScreen({
  account,
  hidden,
  onHide,
  notice,
  receive,
  send,
  payment,
  open,
  onReceive,
  onSend,
  onOpen,
  onOpenPayment,
  onViewAll,
  onOpenList,
  pager,
}: Props) {
  useMoneyReceivedHaptic(account?.activity, open)
  return (
    <>
      <BalanceHead hidden={hidden} onHide={onHide} pager={pager}>
        <ReceiveSend receive={receive} send={send} onReceive={onReceive} onSend={onSend} />
      </BalanceHead>
      {notice}
      <HomeTransactions
        activity={account?.activity}
        payment={payment}
        onOpen={onOpen}
        onOpenPayment={onOpenPayment}
        onViewAll={onViewAll}
      />
      {account && <EntryCards activity={account.activity} onOpen={onOpenList} />}
    </>
  )
}
