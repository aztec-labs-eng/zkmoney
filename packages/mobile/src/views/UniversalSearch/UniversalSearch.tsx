import type {
  ActivityEntry,
  ActivityItem,
  DepositToken,
  EngineContact,
  EngineFailure,
  EngineInvestLine,
  EngineReply,
  EngineL1Wallet,
} from "@obsidion/mobile-engine/protocol"
import investCopy from "@obsidion/wallet-features/invest/InvestScreen/InvestScreen.copy"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/search/search.copy"
import {
  linkLike,
  type MovePlace,
  searchResults,
  type SearchAction,
  type SearchResults,
  type SearchSetting,
} from "@obsidion/wallet-features/search/search"
import {
  enterTarget,
  type Offer,
  offersOf,
  payeesOf,
  recentFirst,
  registryQuery,
  registryRow,
} from "@obsidion/wallet-features/search/searchView"
import { createContext, useContext, useEffect, useRef, useState } from "react"
import { Keyboard, ScrollView, StyleSheet, View, type LayoutRectangle } from "react-native"
import {
  CoinIcon,
  Disc,
  GroupLabel,
  type IconName,
  ListRow,
  type ListRowProps,
  RowGroup,
  SearchBar,
  SearchDock,
  type SearchDockMenu,
  SearchOverlay,
  ShortcutTile,
  size,
  space,
  useTheme,
} from "@obsidion/mobile-ds"
import { useCopy } from "../../hooks/useCopy"
import { givenName, type Person } from "../../logic/contacts/contacts"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { shownAmount } from "../../logic/pay/pay"
import { afterScan, type ScanNext } from "../../logic/scan/scan"
import { fill } from "../../logic/fill/fill"
import { type DepositRow, depositRows } from "../../logic/receive/receive"
import {
  type AppAction,
  dateOrderOf,
  exampleL1WalletName,
  exampleTag,
  isPaste,
  pagesFound,
  searchRow,
  settingsOffered,
  type Suggestion,
  suggestions,
} from "../../logic/search/search"
import type { BarTab } from "../../logic/stack/stack"
import {
  shortAddress,
  l1WalletNameAsWord,
  l1WalletSpelled,
  l1WalletsNamed,
  l1WalletsOffered,
  l1WalletTitle,
} from "../../logic/withdraw/withdraw"
import { ActivityItemRow } from "../ActivityItemRow/ActivityItemRow"
import { ContactItem } from "../ContactItem/ContactItem"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy as scanCopy } from "../ScanScreen/ScanScreen.copy"
import { copy as searchCopy } from "./UniversalSearch.copy"
import type { PayTo } from "../PaySheet/PaySheet"
import { copy as tagCopy } from "../ShareTag/ShareTag.copy"
import { copy as withdrawCopy } from "../WithdrawScreen/WithdrawScreen.copy"
import { networkName } from "../WithdrawScreen/WithdrawScreen"
import { LookupRow, useTagLookup } from "../TagSearch/TagSearch"

const ICONS: Record<AppAction, IconName> = {
  send: "arrow-up-right-bold",
  receive: "arrow-down-left-bold",
  scan: "qr-code",
  contacts: "person",
  activity: "history-clock",
  settings: "settings",
  addMoney: "arrow-down-circle",
  withdraw: "arrow-up-right-bold",
  paylinks: "link",
  yourCode: "at",
  accounts: "home",
  savings: "chart-line-up",
  addToSavings: "arrow-down-left-bold",
  moveToWallet: "arrow-up-right-bold",
  invest: "coins",
}
/** A page's or an action's name. */
const titleOf = (action: AppAction) =>
  action === "invest" ? investCopy.title : copy.actions[action].title
const MOVE_ICONS: Record<MovePlace, IconName> = {
  savings: ICONS.addToSavings,
  wallet: ICONS.moveToWallet,
}
const SETTING_ICONS: Record<SearchSetting, IconName> = {
  hideBalance: "eye-off",
  darkMode: "moon",
  notifications: "bell",
  logOut: "logout",
}
const NO_TARGETS = { people: [], activity: [] }
/** The empty search's pages, three to a row. */
const ROW = 3
const OFFER_ICONS: Record<Offer["kind"], IconName> = { send: ICONS.send, request: ICONS.receive }
/** The marks of the actions the empty search dock suggests, where they differ from their page's. */
const SUGGESTED_ICONS: Partial<Record<AppAction, IconName>> = {
  addMoney: "plus-bold",
  withdraw: "arrow-up",
  addToSavings: ICONS.savings,
}
/** The most tokens a typed deposit offers. */
const TOKENS_SHOWN = 5
/** The phone's order for a numeric date's day and month, which the search reads "12/3" by. */
const DATE_ORDER = dateOrderOf()

interface Props {
  engine: EngineClient
  contacts: readonly EngineContact[]
  /** The Ethereum wallets the account used, which a typed send names by their names. */
  l1Wallets: readonly EngineL1Wallet[]
  /** The tags the account last paid or was paid by, newest first; absent until they are read. */
  recent?: readonly string[]
  activity: readonly ActivityEntry[]
  /** The account's own tag, which the search never offers. */
  ownTag?: string
  /** Opens someone the search found. */
  onOpen(person: Person): void
  /** Opens the chat with a saved wallet the search found. */
  onL1Wallet(address: string): void
  /** Opens Send with a tag in its search, as a pasted pay link asks. */
  onSend(tag: string): void
  /** Opens the claim sheet on a pasted paylink, which the page holds as `id`. */
  onPaylink(id: string): void
  /** Opens the sheet of a pasted split link, which the page holds as `id`. */
  onSplit(id: string): void
  /** Opens the pay sheet for a typed send, to a tag or a saved wallet. */
  onPay(to: PayTo): void
  /** Opens Receive for a typed request without a tag, with its amount. */
  onRequest(amount: string): void
  /**
   * Opens the chat with a person and the request sheet over it, with the amount typed, if any, and
   * the account the registry found for a tag outside the book.
   */
  onAsk(tag: string, amount?: string, address?: string): void
  /** Opens the deposit address of a token Add money lists. */
  onDeposit(token: DepositToken): void
  /** Opens the deposit address of an investing asset whose coin Add money lists. */
  onInvestDeposit(line: EngineInvestLine): void
  /** Opens Add to Savings or Move to Wallet for a typed move, with its amount. */
  onMove(to: MovePlace, amount: string): void
  onDetail(item: ActivityItem): void
  onAction(action: AppAction): void
  /** Whether Wallet hides the balance, which the search's Hide balance switch changes in place. */
  hidden: boolean
  onHide(hide: boolean): void
  /** Picks Dark or Light from the search's Dark mode switch. */
  onDark(dark: boolean): void
  /** Opens the bell's page. */
  onNotifications(): void
  /** Asks to log out, as the menu's Log out does. Absent in the demo, which has no Log out. */
  onLogOut?(): void
  /** The field takes no typing, while no account is open to search for. */
  disabled?: boolean
  /** A Savings move can be priced, so the search offers Savings and its moves. */
  savings: boolean
  /** The investing assets, which the search offers with Investments. Absent while it has none to show. */
  invest?: readonly EngineInvestLine[]
  /**
   * The search sits in the search dock at the screen's foot, beside the grid button and its menu,
   * rather than in the top bar. `hidden` while a page with its own head is open. Empty, it suggests
   * actions with words that start them, and typed, the result Go takes is filled. `onModalChange`
   * tells while the menu or the search is open, so the screen keeps the rest from TalkBack.
   */
  dock?: {
    menu: SearchDockMenu<BarTab>
    hidden: boolean
    onModalChange(modal: boolean): void
  }
}

/**
 * The shell's search, in the top bar or in the search dock: people, activity, pages, a typed send or
 * request, and a pasted code.
 */
export function UniversalSearch({
  engine,
  contacts,
  l1Wallets,
  recent,
  activity,
  ownTag,
  onOpen,
  onL1Wallet,
  onSend,
  onPaylink,
  onSplit,
  onPay,
  onRequest,
  onAsk,
  onDeposit,
  onInvestDeposit,
  onMove,
  onDetail,
  onAction,
  hidden,
  onHide,
  onDark,
  onNotifications,
  onLogOut,
  disabled,
  savings,
  invest,
  dock,
}: Props) {
  const [query, setQuery] = useState("")
  /** The field's text as the last change left it, which the next change is compared with. */
  const text = useRef("")
  /** A link the person pasted, which opens what it asks for by itself once the page has read it. */
  const pasted = useRef<string>(undefined)
  const change = (next: string) => {
    pasted.current = linkLike(next) && isPaste(text.current, next) ? next.trim() : undefined
    text.current = next
    setQuery(next)
  }
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState<LayoutRectangle>()
  const typed = query.trim() !== ""
  const now = Date.now()
  const shown = typed ? activity.map(searchRow) : []
  const parsed = l1WalletNameAsWord(query, l1Wallets)
  // A typed withdrawal reads as a send that pays saved wallets only: "withdraw" offers them all,
  // and "withdraw 20 to etherfi" the one it names. A send pays a tag, or a wallet it names.
  // Withdraw's page stays offered under the wallets, for an address none of them holds.
  const withdrawal = /^\s*withdraw\s*$/i.test(query)
    ? ({ kind: "send" } as const)
    : /^\s*withdraw\s/i.test(query)
    ? searchResults(parsed.trim().replace(/^withdraw/i, "send"), NO_TARGETS, now).intent
    : undefined
  const found: SearchResults<EngineContact, (typeof shown)[number]> = withdrawal
    ? { intent: withdrawal, people: [], activity: [], actions: ["withdraw"], settings: [] }
    : searchResults(parsed, { people: recentFirst(contacts, recent), activity: shown }, now, {
        dateOrder: DATE_ORDER,
        savings,
      })
  const { intent } = found
  const pay = intent?.kind === "send" || intent?.kind === "request" ? intent : undefined
  const lookup = useTagLookup(
    engine,
    contacts,
    withdrawal ? "" : registryQuery(parsed, pay),
    ownTag,
  )
  const link = linkLike(query) ? query.trim() : undefined
  const scanned = useScanned(engine, link, contacts)

  const registered = lookup.kind === "add-offer" ? lookup.tag : undefined
  const payees = pay
    ? payeesOf(pay, { people: contacts, matches: found.people, recent, registered })
    : []
  const offers = pay && !withdrawal ? offersOf(pay, payees, shownAmount, !!ownTag) : []
  const l1Amount = pay?.kind === "send" ? pay.amount : undefined
  const toL1Wallets =
    pay?.kind === "send"
      ? l1WalletsOffered(l1Wallets, { withdrawal: !!withdrawal, amount: l1Amount, name: pay.tag })
      : []
  const paylink = intent?.kind === "paylink" ? intent.amount : undefined
  const move = intent?.kind === "move" ? intent : undefined
  const deposits = useDepositTokens(engine, intent?.kind === "deposit")
  const typedToken = intent?.kind === "deposit" ? intent.token : undefined
  const toDeposit =
    typedToken && deposits.tokens
      ? depositRows(deposits.tokens, invest ?? [], typedToken).slice(0, TOKENS_SHOWN)
      : []
  const { copied, copyText } = useCopy()
  const tagShown = found.copyTag && ownTag ? fill(tagCopy.handle, { tag: ownTag }) : undefined
  const pages = pagesFound(query, found.actions, investCopy.title, invest)
  const settings = settingsOffered(found.settings, { logOut: !!onLogOut })
  const dark = useTheme() === "dark"
  // A plain query finds saved wallets by name too, each opening its chat.
  const namedL1Wallets = !intent && typed ? l1WalletsNamed(l1Wallets, query) : []
  const matched =
    !!tagShown ||
    [found.people, found.activity, pages, settings, namedL1Wallets].some(
      (group) => group.length > 0,
    )
  const awaitingTag =
    !!pay && !pay.tag && !withdrawal && (pay.kind === "send" || pay.amount === undefined)
  const registry = registryRow({
    query,
    intent: pay,
    offered: offers.length + toL1Wallets.length + toDeposit.length > 0 || !!paylink || !!move,
    matched,
    lookup,
  })

  // What a result opens waits for the top bar's search to leave the screen: iOS would take a sheet
  // presented over its Modal down with it. The search dock is no Modal, so it opens at once. Once
  // the search is closing, the first choice stands.
  const then = useRef<() => void>(undefined)
  const leave = (next?: () => void) => {
    if (!open) return
    if (dock) next?.()
    else then.current = next
    setOpen(false)
    Keyboard.dismiss()
  }
  const closed = () => {
    change("")
    const next = then.current
    then.current = undefined
    next?.()
  }
  const take = (offer: Offer) => {
    if (!pay) return
    const { amount } = pay
    if (offer.kind === "send") leave(() => onPay({ kind: "tag", tag: offer.tag, amount }))
    else if (offer.tag) {
      const { tag } = offer
      const address = lookup.kind === "add-offer" && lookup.tag === tag ? lookup.address : undefined
      leave(() => onAsk(tag, amount, address))
    } else leave(() => onRequest(amount ?? ""))
  }
  const go = (next: ScanNext) => {
    if (next.kind === "send") leave(() => onSend(next.tag))
    else if (next.kind === "contact") leave(() => onOpen(next.contact))
    else if (next.kind === "paylink") leave(() => onPaylink(next.id))
    else if (next.kind === "split") leave(() => onSplit(next.id))
  }
  useEffect(() => {
    if (!scanned || pasted.current !== link) return
    pasted.current = undefined
    go(scanned)
  })
  const withdraw = (l1Wallet: EngineL1Wallet) => {
    if (!pay) return
    const { amount } = pay
    leave(() => onPay({ kind: "address", address: l1Wallet.address, amount }))
  }
  const sendPaylink = (amount: string) => leave(() => onPay({ kind: "link", amount }))
  const deposit = (row: DepositRow) =>
    leave(() => ("token" in row ? onDeposit(row.token) : onInvestDeposit(row.line)))
  const moveTo = ({ to, amount }: { to: MovePlace; amount: string }) =>
    leave(() => onMove(to, amount))
  /** What Enter takes, by the key its row has among the results, if anything. */
  const entered = (): { key: string; run(): void } | undefined => {
    const target = enterTarget(pay, offers)
    // Enter takes the wallet a typed name spells out, with an amount unless it's a withdrawal.
    const named = withdrawal || l1Amount !== undefined ? pay?.tag : undefined
    const l1Wallet = named ? l1WalletSpelled(l1Wallets, named) : undefined
    const token =
      toDeposit.find((t) => t.symbol.toLowerCase() === typedToken) ??
      (toDeposit.length === 1 ? toDeposit[0] : undefined)
    if (paylink) return { key: "paylink", run: () => sendPaylink(paylink) }
    if (move) return { key: "move", run: () => moveTo(move) }
    if (token) return { key: `token:${token.key}`, run: () => deposit(token) }
    if (target) return { key: `${target.kind}:${target.tag}`, run: () => take(target) }
    // A tag being looked up may yet be offered, and it wins over a wallet's name.
    if (lookup.kind === "looking-up") return undefined
    if (l1Wallet) return { key: `l1:${l1Wallet.address}`, run: () => withdraw(l1Wallet) }
    if (scanned) return { key: "scanned", run: () => go(scanned) }
  }
  const enter = entered()
  const submit = () => enter?.run()
  /** The row of the result Go takes, which the search dock fills. */
  const hit = dock ? enter?.key : undefined

  const results = (
    <ScrollView
      style={dock ? styles.docked : styles.scroll}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={query ? "on-drag" : "none"}
      automaticallyAdjustKeyboardInsets={!dock}
      contentContainerStyle={dock ? styles.dockedResults : styles.results}
    >
      {offers.map((offer, index) => (
        <IntentRow
          key={`${offer.kind}:${offer.tag}`}
          announce={index === 0}
          icon={OFFER_ICONS[offer.kind]}
          title={offer.title}
          subtitle={givenName({ tag: offer.tag, name: offer.name ?? "" })}
          hit={hit === `${offer.kind}:${offer.tag}`}
          onPress={() => take(offer)}
        />
      ))}
      {toL1Wallets.map((l1Wallet, index) => (
        <IntentRow
          key={l1Wallet.address}
          announce={offers.length === 0 && index === 0}
          icon={ICONS.send}
          hit={hit === `l1:${l1Wallet.address}`}
          title={
            l1Amount === undefined
              ? fill(searchCopy.withdrawTo, { name: l1WalletTitle(l1Wallet) })
              : fill(withdrawal ? searchCopy.withdrawToL1Wallet : searchCopy.sendToL1Wallet, {
                  amount: shownAmount(l1Amount),
                  name: l1WalletTitle(l1Wallet),
                })
          }
          subtitle={
            l1Wallet.name
              ? shortAddress(l1Wallet.address)
              : fill(withdrawCopy.l1Wallet, { network: networkName() })
          }
          onPress={() => withdraw(l1Wallet)}
        />
      ))}
      {paylink && (
        <IntentRow
          icon="link"
          title={fmt(copy.paylink, { amount: shownAmount(paylink) })}
          hit={hit === "paylink"}
          onPress={() => sendPaylink(paylink)}
        />
      )}
      {move && (
        <IntentRow
          icon={MOVE_ICONS[move.to]}
          title={fmt(copy.move[move.to], { amount: shownAmount(move.amount) })}
          hit={hit === "move"}
          onPress={() => moveTo(move)}
        />
      )}
      {toDeposit.map((token, index) => (
        <ListRow
          key={token.key}
          size="large"
          leading={<CoinIcon symbol={token.symbol} chain="ethereum" size={size.avatar} />}
          title={fmt(copy.deposit, { symbol: token.symbol })}
          subtitle={token.name}
          announce={index === 0}
          hit={hit === `token:${token.key}` ? ICONS.addMoney : undefined}
          onPress={() => deposit(token)}
        />
      ))}
      {typedToken && deposits.failure && (
        <FailureMessage
          failure={deposits.failure}
          reports={engine.reports}
          onRetry={deposits.retry}
        />
      )}
      {scanned && <LinkRow next={scanned} hit={hit === "scanned"} onGo={go} />}
      {tagShown && (
        <IntentRow
          icon={copied === "tag" ? "check" : "copy"}
          title={copy.copyTag.title}
          subtitle={tagShown}
          announce={false}
          onPress={() => void copyText("tag", tagShown)}
        />
      )}
      {!intent && (
        <PeopleSection
          people={found.people}
          onOpen={(contact) => leave(() => onOpen({ tag: contact.tag }))}
        />
      )}
      <L1WalletsSection
        l1Wallets={namedL1Wallets}
        onOpen={(address) => leave(() => onL1Wallet(address))}
      />
      {registry === "lookup" && (
        <LookupRow
          lookup={lookup}
          reports={engine.reports}
          onOpen={(person) => leave(() => onOpen(person))}
        />
      )}
      {registry === "noResults" && !awaitingTag && (
        <ListRow size="large" title={copy.noResults} announce />
      )}
      <ActivitySection
        items={found.activity}
        now={now}
        onOpen={(item) => leave(() => onDetail(item))}
      />
      <SettingsSection
        settings={settings}
        hidden={hidden}
        dark={dark}
        onHide={onHide}
        onDark={onDark}
        onNotifications={() => leave(onNotifications)}
        onLogOut={() => leave(onLogOut)}
      />
      {typed ? (
        <PagesSection actions={pages} onOpen={(action) => leave(() => onAction(action))} />
      ) : dock ? (
        <SuggestedSection
          suggested={suggestions(searchCopy.examples, {
            tag: exampleTag(contacts, recent),
            l1WalletName: exampleL1WalletName(l1Wallets),
            savings,
            investCoin: invest?.find((line) => line.coin)?.coin?.symbol,
          })}
          onOpen={(action) => leave(() => onAction(action))}
        />
      ) : (
        <StartSection actions={found.actions} onOpen={(action) => leave(() => onAction(action))} />
      )}
    </ScrollView>
  )

  if (dock)
    return (
      <SearchDock
        menu={dock.menu}
        hidden={dock.hidden}
        open={open}
        onOpen={() => setOpen(true)}
        onClose={() => leave()}
        value={query}
        onChangeText={change}
        label={copy.label}
        placeholder={searchCopy.placeholder}
        clear={{ label: searchCopy.clear, onPress: () => change("") }}
        onSubmit={submit}
        onClosed={closed}
        onModalChange={dock.onModalChange}
        disabled={disabled}
      >
        <OnCard.Provider value>{results}</OnCard.Provider>
      </SearchDock>
    )
  return (
    <>
      <SearchBar
        label={copy.label}
        placeholder={searchCopy.placeholder}
        onPress={(at) => {
          setFrom(at)
          setOpen(true)
        }}
        disabled={disabled}
      />
      <SearchOverlay
        open={open}
        value={query}
        onChangeText={change}
        label={copy.label}
        placeholder={searchCopy.placeholder}
        hints={hintsOf({ contacts, recent, l1Wallets, activity, now })}
        close={{ label: copy.cancel, onPress: () => leave() }}
        clear={{ label: searchCopy.clear, onPress: () => change("") }}
        onSubmit={submit}
        onClosed={closed}
        from={from}
      >
        {results}
      </SearchOverlay>
    </>
  )
}

/** Add money's tokens, read from the page once a typed deposit needs them, or why the read failed. */
function useDepositTokens(
  engine: EngineClient,
  wanted: boolean,
): { tokens?: readonly DepositToken[]; failure?: EngineFailure; retry(): void } {
  const [tokens, setTokens] = useState<DepositToken[]>()
  const [failure, setFailure] = useState<EngineFailure>()
  useEffect(() => {
    if (!wanted || tokens || failure) return
    let current = true
    void engine.request("depositTokens", null).then((reply) => {
      if (!current) return
      if (reply.ok) setTokens(reply.value)
      else setFailure(reply.failure)
    })
    return () => {
      current = false
    }
  }, [engine, wanted, tokens, failure])
  return { tokens, failure, retry: () => setFailure(undefined) }
}

/** What a pasted link or code opens, once the scanner's reader has read it. */
function useScanned(
  engine: EngineClient,
  link: string | undefined,
  contacts: readonly EngineContact[],
): ScanNext | undefined {
  const [reading, setReading] = useState<{ text: string; reply: EngineReply<"readScan"> }>()

  useEffect(() => {
    if (!link) {
      // The page may have dropped a paylink read before, once its claim sheet closed.
      setReading(undefined)
      return
    }
    let current = true
    void engine.request("readScan", { text: link }).then((reply) => {
      if (current) setReading({ text: link, reply })
    })
    return () => {
      current = false
    }
  }, [engine, link])

  if (!reading || reading.text !== link) return undefined
  return afterScan(reading.reply, contacts)
}

/** The search shows in the search dock, where a group's label lines up with its rows' text. */
const OnCard = createContext(false)

function SectionLabel({ children }: { children: string }) {
  const label = <GroupLabel>{children}</GroupLabel>
  return useContext(OnCard) ? <View style={styles.cardLabel}>{label}</View> : label
}

function PeopleSection({
  people,
  onOpen,
}: {
  people: readonly EngineContact[]
  onOpen(contact: EngineContact): void
}) {
  if (people.length === 0) return null
  return (
    <>
      <SectionLabel>{copy.sections.people}</SectionLabel>
      {people.map((contact) => (
        <ContactItem key={contact.tag} contact={contact} onPress={() => onOpen(contact)} />
      ))}
    </>
  )
}

/** The saved wallets whose name the query holds, each opening its chat. */
function L1WalletsSection({
  l1Wallets,
  onOpen,
}: {
  l1Wallets: readonly EngineL1Wallet[]
  onOpen(address: string): void
}) {
  if (l1Wallets.length === 0) return null
  return (
    <>
      <SectionLabel>{withdrawCopy.l1Wallets}</SectionLabel>
      {l1Wallets.map((l1Wallet) => (
        <ListRow
          key={l1Wallet.address}
          size="large"
          leading={<Disc icon="wallet" tone="control" size={size.rowMark} />}
          title={l1WalletTitle(l1Wallet)}
          subtitle={shortAddress(l1Wallet.address)}
          onPress={() => onOpen(l1Wallet.address)}
        />
      ))}
    </>
  )
}

function ActivitySection({
  items,
  now,
  onOpen,
}: {
  items: readonly ActivityEntry[]
  now: number
  onOpen(item: ActivityItem): void
}) {
  if (items.length === 0) return null
  return (
    <>
      <SectionLabel>{copy.sections.activity}</SectionLabel>
      <RowGroup>
        {items.map((item) => (
          <ActivityItemRow key={item.id} item={item} now={now} dated onOpen={onOpen} />
        ))}
      </RowGroup>
    </>
  )
}

/**
 * The settings a query names, under Settings' title. Hide balance and Dark mode change in place, with
 * the search open; Notifications and Log out leave it first.
 */
function SettingsSection({
  settings,
  hidden,
  dark,
  onHide,
  onDark,
  onNotifications,
  onLogOut,
}: {
  settings: readonly SearchSetting[]
  hidden: boolean
  dark: boolean
  onHide(hide: boolean): void
  onDark(dark: boolean): void
  onNotifications(): void
  onLogOut(): void
}) {
  if (settings.length === 0) return null
  const toggles: Partial<Record<SearchSetting, ListRowProps["toggle"]>> = {
    hideBalance: { on: hidden, onChange: onHide },
    darkMode: { on: dark, onChange: onDark },
  }
  const opens: Partial<Record<SearchSetting, () => void>> = {
    notifications: onNotifications,
    logOut: onLogOut,
  }
  return (
    <>
      <SectionLabel>{copy.actions.settings.title}</SectionLabel>
      {settings.map((setting) => (
        <ListRow
          key={setting}
          size="large"
          leading={<Disc icon={SETTING_ICONS[setting]} tone="control" size={size.avatar} />}
          title={copy.settings[setting].title}
          toggle={toggles[setting]}
          onPress={opens[setting]}
        />
      ))}
    </>
  )
}

/** The pages a query names. */
function PagesSection({
  actions,
  onOpen,
}: {
  actions: readonly AppAction[]
  onOpen(action: AppAction): void
}) {
  if (actions.length === 0) return null
  return (
    <>
      <SectionLabel>{copy.sections.actions}</SectionLabel>
      {actions.map((action) => (
        <ListRow
          key={action}
          size="large"
          leading={<Disc icon={ICONS[action]} tone="control" size={size.avatar} />}
          title={titleOf(action)}
          onPress={() => onOpen(action)}
        />
      ))}
    </>
  )
}

/**
 * What the empty field shows in turn, in the person's own words: a send to the contact they last
 * paid, a request, a withdrawal to their first named wallet, that contact found, a week that finds
 * some of their activity, and a setting. Each finds or does what it says when typed, and what the
 * account can't use yet is left out.
 */
function hintsOf({
  contacts,
  recent,
  l1Wallets,
  activity,
  now,
}: {
  contacts: readonly EngineContact[]
  recent?: readonly string[]
  l1Wallets: readonly EngineL1Wallet[]
  activity: readonly ActivityEntry[]
  now: number
}): string[] {
  const { examples } = searchCopy
  const tag = exampleTag(contacts, recent)
  const name = exampleL1WalletName(l1Wallets)
  const week = [copy.lastWeek, copy.thisWeek].find(
    (words) => searchResults(words, { people: [], activity }, now).activity.length > 0,
  )
  const withdraw = name
    ? fill(examples.withdraw, { name })
    : l1Wallets.length > 0
    ? examples.withdrawAny
    : undefined
  return [
    tag ? fill(examples.send, { tag }) : examples.sendAnyone,
    examples.request,
    withdraw,
    tag ? fill(examples.person, { tag }) : undefined,
    week,
    examples.setting,
  ].filter((hint) => hint !== undefined)
}

/** The empty search: every page as a square tile. */
function StartSection({
  actions,
  onOpen,
}: {
  actions: readonly SearchAction[]
  onOpen(action: SearchAction): void
}) {
  const rows = Array.from({ length: Math.ceil(actions.length / ROW) }, (_, index) =>
    actions.slice(index * ROW, (index + 1) * ROW),
  )
  return (
    <View style={styles.grid}>
      {rows.map((row) => (
        <View key={row.join()} style={styles.gridRow}>
          {row.map((action) => (
            <ShortcutTile
              key={action}
              icon={ICONS[action]}
              label={copy.actions[action].title}
              onPress={() => onOpen(action)}
            />
          ))}
          {Array.from({ length: ROW - row.length }, (_, index) => (
            <View key={index} style={styles.cell} />
          ))}
        </View>
      ))}
    </View>
  )
}

/** The empty search dock: the actions it suggests, each with words that start it, as typed. */
function SuggestedSection({
  suggested,
  onOpen,
}: {
  suggested: readonly Suggestion[]
  onOpen(action: AppAction): void
}) {
  return (
    <>
      <SectionLabel>{searchCopy.suggested}</SectionLabel>
      {suggested.map(({ action, example }) => (
        <ListRow
          key={action}
          size="large"
          leading={
            <Disc
              icon={SUGGESTED_ICONS[action] ?? ICONS[action]}
              tone="control"
              size={size.avatar}
            />
          }
          title={titleOf(action)}
          subtitle={`“${example}”`}
          onPress={() => onOpen(action)}
        />
      ))}
    </>
  )
}

/** What a pasted link or code opens, or why the app can't open it. `hit`: Go takes it. */
function LinkRow({
  next,
  hit,
  onGo,
}: {
  next: ScanNext
  hit: boolean
  onGo(next: ScanNext): void
}) {
  switch (next.kind) {
    case "send":
      return (
        <IntentRow
          icon={ICONS.send}
          title={fmt(copy.sendTo, { tag: next.tag })}
          hit={hit}
          onPress={() => onGo(next)}
        />
      )
    case "contact":
      return <ContactItem contact={next.contact} onPress={() => onGo(next)} />
    case "paylink":
      return (
        <IntentRow icon="link" title={searchCopy.paylink} hit={hit} onPress={() => onGo(next)} />
      )
    case "split":
      return <IntentRow icon="link" title={searchCopy.split} hit={hit} onPress={() => onGo(next)} />
    case "missing":
      return (
        <ListRow
          size="large"
          title={scanCopy.missing.title}
          subtitle={scanCopy.missing[next.feature]}
          announce
        />
      )
    case "problem":
      return <ListRow size="large" title={scanCopy.problem[next.problem]} announce />
  }
}

function IntentRow({
  icon,
  title,
  subtitle,
  announce = true,
  hit,
  onPress,
}: {
  icon: IconName
  title: string
  subtitle?: string
  announce?: boolean
  /** Go takes it: the search dock fills it. */
  hit?: boolean
  onPress(): void
}) {
  return (
    <ListRow
      size="large"
      leading={<Disc icon={icon} tone={hit ? "onBrand" : "control"} size={size.avatar} />}
      title={title}
      subtitle={subtitle}
      announce={announce}
      hit={hit ? icon : undefined}
      onPress={onPress}
    />
  )
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  results: { gap: space[4], paddingBottom: space[24] },
  docked: { flexGrow: 0, flexShrink: 1 },
  dockedResults: { gap: space[4] },
  cardLabel: { paddingHorizontal: space[8], paddingTop: space[8] },
  grid: { gap: space[8], padding: space[4] },
  gridRow: { flexDirection: "row", gap: space[8] },
  cell: { flex: 1 },
})
