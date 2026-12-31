import type { ActivityItem, DepositToken, EngineInvestLine } from "@obsidion/mobile-engine/protocol"
import { useCallback, useReducer, useState } from "react"
import {
  NO_FILTERS,
  type ActivityFilters,
} from "@obsidion/wallet-features/activity/activityFilters"
import type { Person } from "../../logic/contacts/contacts"
import type { WalletAccount } from "../../logic/engineClient/engineClient"
import type { AddedKey } from "../../logic/keyAdd/keyAdd"
import type { MoveDirection } from "../../logic/savings/savingsMove"
import { NO_PAGE_SHEET, sheetAfter } from "../../logic/sheet/sheet"
import {
  back,
  isBarTab,
  type BarTab,
  type InvestFrom,
  type Opener,
  type Tab,
  type Where,
} from "../../logic/stack/stack"
import { ROWS_PER_PAGE } from "../ActivityScreen/ActivityScreen"
import type { InvestOpening } from "../InvestWithdrawSheet/InvestWithdrawSheet"
import type { PayTo } from "../PaySheet/PaySheet"
import type { Renamed } from "../RenameSheet/RenameSheet"
import type { OpenedRequest } from "../RequestSheet/RequestSheet"

/** The page over a tab's page: a contact's, or a saved wallet's by its address. */
export type Over = { kind: "person"; person: Person } | { kind: "l1Wallet"; address: string }

/**
 * A sheet a press on a page opened: Send's and Receive's first asks, an activity item's detail, the
 * outcome of the failed payment Wallet carries or of the queued one a restart dropped, a request to
 * a contact, a contact's or saved wallet's rename, an open request's from its bubble, the pay sheet
 * with the account it opened on, since it outlives a page that loses the account, a move to or from
 * Savings with the figure it opens with, a Savings vault's details, or Activity's filters.
 */
type PageSheet =
  | { kind: "send" }
  | { kind: "receive" }
  /** `cancel` opens it on the question before a paylink is cancelled. */
  | { kind: "detail"; item: ActivityItem; cancel?: true }
  | { kind: "outcome" }
  | { kind: "dropped" }
  | { kind: "ask"; tag: string; amount?: string }
  | { kind: "rename"; renamed: Renamed }
  | { kind: "request"; request: OpenedRequest }
  | { kind: "pay"; to: PayTo; account: WalletAccount }
  | { kind: "move"; direction: MoveDirection; amount?: string; holding?: string }
  | { kind: "vault"; id: string }
  /** The line as it was opened, which stays once a delisted asset is withdrawn in full. */
  | {
      kind: "investWithdraw"
      line: EngineInvestLine
      opening?: InvestOpening
    }
  | { kind: "keyAdd"; key?: AddedKey }
  | { kind: "filters" }
  | { kind: "payWay"; id?: number }

/** The bill the split form opens on: Request link's amount and note. */
interface Bill {
  total: string
  note: string
}

export type Navigation = ReturnType<typeof useNavigation>

interface Options {
  /** Runs each time `open` shows a page. A contact's or saved wallet's page doesn't run it. */
  onOpen(): void
  /** The app splits bills, so a split's row opens its page. */
  splits: boolean
}

/**
 * Where the person is: the tab, the page over it, the sheet and the scanner, what each opens with,
 * and the moves between them.
 */
export function useNavigation({ onOpen, splits }: Options) {
  /** The tab the bar shows. The app opens on Accounts, and the way in draws there. */
  const [bar, setBar] = useState<BarTab>("accounts")
  const [tab, setTab] = useState<Tab>(bar)
  /** The contact or saved wallet page open over the tab, if any. */
  const [over, setOver] = useState<Over>()
  const person = over?.kind === "person" ? over.person : undefined
  /** Where Contacts' back goes: the page it was opened from. */
  const [contactsFrom, setContactsFrom] = useState<Opener>("send")
  /** How many rows Activity shows: a page more each time it nears its end. */
  const [shown, setShown] = useState(ROWS_PER_PAGE)
  /**
   * The sheet a press on a page opened, one at a time: opening one replaces the one open. It shows
   * under the count of sheets opened, so a sheet reopened like the one sliding off is its own.
   */
  const [{ sheet: pageSheet, opens }, changeSheet] = useReducer(
    sheetAfter<PageSheet>,
    NO_PAGE_SHEET,
  )
  const openSheet = (next: PageSheet) => changeSheet({ open: next })
  /** Closes `sheet`, unless a sheet opened since has replaced it. */
  const closeSheet = (sheet?: PageSheet) => sheet && changeSheet({ close: sheet })
  /** An item's detail sheet, or a split's page, which its row opens as the web's does. */
  const openDetail = (item: ActivityItem) =>
    item.kind === "split"
      ? splits
        ? openSplit(item.index)
        : undefined
      : openSheet({ kind: "detail", item })
  const openCancel = (item: ActivityItem) => openSheet({ kind: "detail", item, cancel: true })
  const paying = pageSheet?.kind === "pay" ? pageSheet : undefined
  const moving = pageSheet?.kind === "move" ? pageSheet : undefined
  const vaultSheet = pageSheet?.kind === "vault" ? pageSheet : undefined
  const investWithdrawing = pageSheet?.kind === "investWithdraw" ? pageSheet : undefined
  const detail = pageSheet?.kind === "detail" ? pageSheet : undefined
  const askedSheet = pageSheet?.kind === "request" ? pageSheet : undefined
  const asked = askedSheet?.request
  /** The scanner is open. */
  const [scanning, setScanning] = useState(false)
  /** The token the deposit address page takes. */
  const [depositToken, setDepositToken] = useState<DepositToken>()
  /** The investing asset the Invest deposit page buys, and the page it opened from. */
  const [investing, setInvesting] = useState<EngineInvestLine>()
  const [investFrom, setInvestFrom] = useState<InvestFrom>()
  /** The id of the investing asset whose page is open. */
  const [investAsset, setInvestAsset] = useState<string>()
  /** What Send's search holds as it opens: a tag the scanner read, else nothing. */
  const [sendQuery, setSendQuery] = useState("")
  const [requestAmount, setRequestAmount] = useState("")
  /** The bill the split form opens on, or none. */
  const [bill, setBill] = useState<Bill>()
  /** The split whose page shows, and whether the form just created it. */
  const [split, setSplit] = useState<{ index: number; created?: true }>({ index: 0 })
  /** Where the open requests' and paylinks' back goes: Activity, or the tab's own page. */
  const [listFrom, setListFrom] = useState<Where["listFrom"]>()
  /** Where the back of the requests from outside the contacts goes, when not Contacts. */
  const [requestsFrom, setRequestsFrom] = useState<Where["requestsFrom"]>()
  /** The filters on Activity's list. */
  const [activityFilters, setActivityFilters] = useState<ActivityFilters>(NO_FILTERS)
  const closePay = useCallback(() => {
    if (paying) changeSheet({ close: paying })
  }, [paying])
  const closeMove = useCallback(() => {
    if (moving) changeSheet({ close: moving })
  }, [moving])
  const closeInvestWithdraw = useCallback(() => {
    if (investWithdrawing) changeSheet({ close: investWithdrawing })
  }, [investWithdrawing])
  /** Opens a tab's own page, or a page over the open tab's. Activity opens on `filters`. */
  const open = (next: Tab, filters: ActivityFilters = NO_FILTERS) => {
    if (isBarTab(next)) setBar(next)
    setTab(next)
    setOver(undefined)
    setShown(ROWS_PER_PAGE)
    setActivityFilters(filters)
    onOpen()
  }
  /** Lists Activity under `filters`, from its newest row. */
  const filterActivity = (filters: ActivityFilters) => {
    setActivityFilters(filters)
    setShown(ROWS_PER_PAGE)
  }
  const showAccounts = () => {
    setBar("accounts")
    setTab("accounts")
    setOver(undefined)
  }
  const showMore = () => setShown((rows) => rows + ROWS_PER_PAGE)
  const openSend = (query = "") => {
    setSendQuery(query)
    open("send")
  }
  const openRequest = (amount = "") => {
    setRequestAmount(amount)
    open("request")
  }
  /** Opens the split form on `next`, or on no bill. */
  const openSplitForm = (next?: Bill) => {
    setBill(next)
    open("split")
  }
  const openSplit = (index: number, created?: true) => {
    setSplit({ index, ...(created && { created }) })
    open("splitPage")
  }
  const openContacts = () => {
    if (tab !== "contacts" && tab !== "requests") setContactsFrom(tab)
    open("contacts")
  }
  /** Opens the open requests or paylinks, whose back keeps the filters on Activity. */
  const openList = (list: "openRequests" | "openPaylinks") => {
    setListFrom(tab === "activity" ? "activity" : undefined)
    open(list, activityFilters)
  }
  /** Opens the requests from outside the contacts, over Contacts or over the open requests. */
  const openNonContacts = () => {
    setRequestsFrom(tab === "openRequests" ? tab : undefined)
    open("requests")
  }
  const openDeposit = (token: DepositToken) => {
    setDepositToken(token)
    open("deposit")
  }
  const openInvestAsset = (id: string) => {
    setInvestAsset(id)
    open("investAsset")
  }
  /** Shows Invest in place of the page of an asset that left it. */
  const leaveInvestAsset = () => setTab("invest")
  /**
   * Opens an investing asset's deposit page over the page it was picked on. An account claiming
   * its @tag or owing its registration uses Add money.
   */
  const investDeposit = (line: EngineInvestLine, from?: InvestFrom) => {
    if (line.deposit === "page") return open("addFunds")
    setInvesting(line)
    setInvestFrom(from)
    open("investDeposit")
  }
  const where: Where = {
    bar,
    tab,
    contactsFrom,
    investFrom,
    listFrom,
    requestsFrom,
    person: !!over,
  }
  const openPerson = (next: Person) => setOver({ kind: "person", person: next })
  /** Leaves the open page for the one under it. */
  const goBack = (to: Where) =>
    to.tab === tab ? setOver(undefined) : open(to.tab, activityFilters)
  /** A page's own back, where the page under it depends on how it opened. */
  const leave = () => {
    const to = back(where)
    if (to) goBack(to)
  }

  return {
    bar,
    tab,
    over,
    person,
    contactsFrom,
    shown,
    pageSheet,
    opens,
    paying,
    moving,
    vaultSheet,
    investWithdrawing,
    detail,
    askedSheet,
    asked,
    scanning,
    depositToken,
    investing,
    investFrom,
    investAsset,
    sendQuery,
    requestAmount,
    activityFilters,
    filterActivity,
    where,
    openSheet,
    closeSheet,
    closePay,
    closeMove,
    closeInvestWithdraw,
    openDetail,
    openCancel,
    setOver,
    setScanning,
    open,
    showAccounts,
    showMore,
    openSend,
    openRequest,
    openContacts,
    openList,
    openNonContacts,
    openDeposit,
    openInvestAsset,
    leaveInvestAsset,
    investDeposit,
    openPerson,
    goBack,
    leave,
    bill,
    split,
    openSplitForm,
    openSplit,
  }
}
