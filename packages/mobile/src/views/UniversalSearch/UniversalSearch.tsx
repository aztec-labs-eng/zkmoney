import type {
  ActivityItem,
  EngineContact,
  EngineReply,
  EngineL1Wallet,
} from "@obsidion/mobile-engine/protocol"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/search/search.copy"
import {
  linkLike,
  searchResults,
  type SearchAction,
  type SearchResults,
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
import { useEffect, useRef, useState } from "react"
import { Keyboard, ScrollView, StyleSheet, View, type LayoutRectangle } from "react-native"
import {
  Disc,
  GroupLabel,
  type IconName,
  ListRow,
  SearchBar,
  SearchOverlay,
  ShortcutTile,
  size,
  space,
} from "@obsidion/mobile-ds"
import { givenName, type Person } from "../../logic/contacts/contacts"
import { rowView } from "../../logic/activity/activity"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { shownAmount } from "../../logic/pay/pay"
import { afterScan, type ScanNext } from "../../logic/scan/scan"
import { fill } from "../../logic/fill/fill"
import { exampleL1WalletName, exampleTag, isPaste } from "../../logic/search/search"
import {
  shortAddress,
  l1WalletNameAsWord,
  l1WalletSpelled,
  l1WalletsNamed,
  l1WalletTitle,
} from "../../logic/withdraw/withdraw"
import { ActivityItemRow } from "../ActivityItemRow/ActivityItemRow"
import { ContactItem } from "../ContactItem/ContactItem"
import { copy as scanCopy } from "../ScanScreen/ScanScreen.copy"
import { copy as searchCopy } from "./UniversalSearch.copy"
import type { PayTo } from "../PaySheet/PaySheet"
import { copy as withdrawCopy } from "../WithdrawScreen/WithdrawScreen.copy"
import { LookupRow, useTagLookup } from "../TagSearch/TagSearch"

const ICONS: Record<SearchAction, IconName> = {
  send: "arrow-up-right-bold",
  receive: "arrow-down-left-bold",
  scan: "qr-code",
  contacts: "person",
  activity: "history-clock",
  settings: "settings",
}
const NO_TARGETS = { people: [], activity: [] }
/** The empty search's pages, three to a row. */
const ROW = 3
const OFFER_ICONS: Record<Offer["kind"], IconName> = { send: ICONS.send, request: ICONS.receive }

interface Props {
  engine: EngineClient
  contacts: readonly EngineContact[]
  /** The Ethereum wallets the account used, which a typed send names by their names. */
  l1Wallets: readonly EngineL1Wallet[]
  /** The tags the account last paid or was paid by, newest first; absent until they are read. */
  recent?: readonly string[]
  activity: readonly ActivityItem[]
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
  /** Opens the pay sheet for a typed send, to a tag or a saved wallet. */
  onPay(to: PayTo): void
  /** Opens Receive for a typed request, with its amount. */
  onRequest(amount: string): void
  onDetail(item: ActivityItem): void
  onAction(action: SearchAction): void
  /** The field takes no typing, while no account is open to search for. */
  disabled?: boolean
}

/** The top bar's search: people, activity, pages, a typed send or request, and a pasted code. */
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
  onPay,
  onRequest,
  onDetail,
  onAction,
  disabled,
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
  const shown = typed
    ? activity.map((item) => ({ ...item, status: rowView(item).status?.label }))
    : []
  const parsed = l1WalletNameAsWord(query, l1Wallets)
  // "withdraw 20 to etherfi" pays a saved wallet only. A send pays a tag, or a wallet it names.
  const withdrawal = /^\s*withdraw\s/i.test(query)
    ? searchResults(parsed.trim().replace(/^withdraw/i, "send"), NO_TARGETS, now).intent
    : undefined
  const found: SearchResults<EngineContact, (typeof shown)[number]> = withdrawal
    ? { intent: withdrawal, people: [], activity: [], actions: [] }
    : searchResults(parsed, { people: recentFirst(contacts, recent), activity: shown }, now)
  const { intent } = found
  const lookup = useTagLookup(
    engine,
    contacts,
    withdrawal ? "" : registryQuery(parsed, intent),
    ownTag,
  )
  const link = linkLike(query) ? query.trim() : undefined
  const scanned = useScanned(engine, link, contacts)

  const registered = lookup.kind === "add-offer" ? lookup.tag : undefined
  const payees = intent
    ? payeesOf(intent, { people: contacts, matches: found.people, recent, registered })
    : []
  const offers = intent && !withdrawal ? offersOf(intent, payees, shownAmount) : []
  // A saved wallet's row names its amount, so a send without one offers tags only.
  const l1Amount = intent?.kind === "send" ? intent.amount : undefined
  const toL1Wallets =
    l1Amount === undefined
      ? []
      : intent?.tag
      ? l1WalletsNamed(l1Wallets, intent.tag)
      : withdrawal
      ? l1Wallets
      : []
  // A plain query finds saved wallets by name too, each opening its chat.
  const namedL1Wallets = !intent && typed ? l1WalletsNamed(l1Wallets, query) : []
  const matched =
    found.people.length + found.activity.length + found.actions.length + namedL1Wallets.length > 0
  const awaitingTag = intent?.kind === "send" && !intent.tag && !withdrawal
  const registry = registryRow({
    query,
    intent,
    offered: offers.length + toL1Wallets.length > 0,
    matched,
    lookup,
  })

  // What a result opens waits for the search to leave the screen: iOS would take a sheet presented
  // over it down with it. Once the search is closing, the first choice stands.
  const then = useRef<() => void>(undefined)
  const leave = (next?: () => void) => {
    if (!open) return
    then.current = next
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
    if (!intent) return
    if (intent.kind === "send")
      leave(() => onPay({ kind: "tag", tag: offer.tag, amount: intent.amount }))
    else leave(() => onRequest(intent.amount))
  }
  const go = (next: ScanNext) => {
    if (next.kind === "send") leave(() => onSend(next.tag))
    else if (next.kind === "contact") leave(() => onOpen(next.contact))
    else if (next.kind === "paylink") leave(() => onPaylink(next.id))
  }
  useEffect(() => {
    if (!scanned || pasted.current !== link) return
    pasted.current = undefined
    go(scanned)
  })
  const withdraw = (l1Wallet: EngineL1Wallet) => {
    if (!intent) return
    const { amount } = intent
    leave(() => onPay({ kind: "address", address: l1Wallet.address, amount }))
  }
  const submit = () => {
    const target = enterTarget(intent, offers)
    const l1Wallet =
      l1Amount !== undefined && intent?.tag ? l1WalletSpelled(l1Wallets, intent.tag) : undefined
    if (target) take(target)
    // A tag being looked up may yet be offered, and it wins over a wallet's name.
    else if (lookup.kind === "looking-up") return
    else if (l1Wallet) withdraw(l1Wallet)
    else if (scanned) go(scanned)
  }

  const results = (
    <ScrollView
      style={styles.scroll}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={query ? "on-drag" : "none"}
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={styles.results}
    >
      {offers.map((offer, index) => (
        <IntentRow
          key={offer.tag}
          announce={index === 0}
          icon={OFFER_ICONS[offer.kind]}
          title={offer.title}
          subtitle={givenName({ tag: offer.tag, name: offer.name ?? "" })}
          onPress={() => take(offer)}
        />
      ))}
      {l1Amount !== undefined &&
        toL1Wallets.map((l1Wallet, index) => (
          <IntentRow
            key={l1Wallet.address}
            announce={offers.length === 0 && index === 0}
            icon={ICONS.send}
            title={fill(withdrawal ? searchCopy.withdrawToL1Wallet : searchCopy.sendToL1Wallet, {
              amount: shownAmount(l1Amount),
              name: l1WalletTitle(l1Wallet),
            })}
            subtitle={l1Wallet.name ? shortAddress(l1Wallet.address) : withdrawCopy.l1Wallet}
            onPress={() => withdraw(l1Wallet)}
          />
        ))}
      {scanned && <LinkRow next={scanned} onGo={go} />}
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
      {typed ? (
        <PagesSection actions={found.actions} onOpen={(action) => leave(() => onAction(action))} />
      ) : (
        <StartSection actions={found.actions} onOpen={(action) => leave(() => onAction(action))} />
      )}
    </ScrollView>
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
      <GroupLabel>{copy.sections.people}</GroupLabel>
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
      <GroupLabel>{withdrawCopy.l1Wallets}</GroupLabel>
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
  items: readonly ActivityItem[]
  now: number
  onOpen(item: ActivityItem): void
}) {
  if (items.length === 0) return null
  return (
    <>
      <GroupLabel>{copy.sections.activity}</GroupLabel>
      {items.map((item) => (
        <ActivityItemRow key={item.id} item={item} now={now} onOpen={onOpen} />
      ))}
    </>
  )
}

/** The pages a query names. */
function PagesSection({
  actions,
  onOpen,
}: {
  actions: readonly SearchAction[]
  onOpen(action: SearchAction): void
}) {
  if (actions.length === 0) return null
  return (
    <>
      <GroupLabel>{copy.sections.actions}</GroupLabel>
      {actions.map((action) => (
        <ListRow
          key={action}
          size="large"
          leading={<Disc icon={ICONS[action]} tone="control" size={size.avatar} />}
          title={copy.actions[action].title}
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
  activity: readonly ActivityItem[]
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

/** What a pasted link or code opens, or why the app can't open it. */
function LinkRow({ next, onGo }: { next: ScanNext; onGo(next: ScanNext): void }) {
  switch (next.kind) {
    case "send":
      return (
        <IntentRow
          icon={ICONS.send}
          title={fmt(copy.sendTo, { tag: next.tag })}
          onPress={() => onGo(next)}
        />
      )
    case "contact":
      return <ContactItem contact={next.contact} onPress={() => onGo(next)} />
    case "paylink":
      return <IntentRow icon="link" title={searchCopy.paylink} onPress={() => onGo(next)} />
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
  onPress,
}: {
  icon: IconName
  title: string
  subtitle?: string
  announce?: boolean
  onPress(): void
}) {
  return (
    <ListRow
      size="large"
      leading={<Disc icon={icon} tone="control" size={size.avatar} />}
      title={title}
      subtitle={subtitle}
      announce={announce}
      onPress={onPress}
    />
  )
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  results: { gap: space[4], paddingBottom: space[24] },
  grid: { gap: space[8], padding: space[4] },
  gridRow: { flexDirection: "row", gap: space[8] },
  cell: { flex: 1 },
})
