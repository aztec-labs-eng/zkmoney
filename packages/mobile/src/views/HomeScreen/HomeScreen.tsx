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
  /** Absent on the way in: the page draws from a launch's first frame, before the account opens. */
  account?: WalletAccount
  /** The figure shows as dots, as the web wallet's eye hides it. */
  hidden: boolean
  onHide(hidden: boolean): void
  /** What the way in, a payment or the account's setup says, under Receive and Send. */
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
  onViewAll(): void
  /** The tab bar's tabs, as dots under the balance. */
  pager: BalancePager
}

/** Wallet's head: the wallet's balance, or a guest's $0 with a line on how to start. */
export function walletHead(
  account: WalletAccount | undefined,
  guest: boolean | undefined,
): BalancePage {
  return { label: copy.wallet, spoken: copy.balance, figure: account?.balance, guest }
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
  send,
  payment,
  open,
  onReceive,
  onSend,
  onOpen,
  onViewAll,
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
        onViewAll={onViewAll}
      />
    </>
  )
}
