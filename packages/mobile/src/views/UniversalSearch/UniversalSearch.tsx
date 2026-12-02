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
import { useEffect, useState } from "react"
import { Keyboard, ScrollView, StyleSheet } from "react-native"
import { useSafeAreaFrame, useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Disc,
  GroupLabel,
  type IconName,
  layout,
  ListRow,
  SearchField,
  size,
  space,
} from "@obsidion/mobile-ds"
import { givenName, type Person } from "../../logic/contacts/contacts"
import { rowView } from "../../logic/activity/activity"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { shownAmount } from "../../logic/pay/pay"
import { afterScan, type ScanNext } from "../../logic/scan/scan"
import { fill } from "../../logic/fill/fill"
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
import { networkName } from "../WithdrawScreen/WithdrawScreen"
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
  /** Opens Send with a tag in its search, as a pasted pay link asks. */
  onSend(tag: string): void
  /** Opens the pay sheet for a typed send, to a tag or a saved wallet. */
  onPay(to: PayTo): void
  /** Opens Receive for a typed request, with its amount. */
  onRequest(amount: string): void
  onDetail(item: ActivityItem): void
  onAction(action: SearchAction): void
  /** Whether the search is open: focused, or holding a query. */
  onOpenChange(open: boolean): void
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
  onSend,
  onPay,
  onRequest,
  onDetail,
  onAction,
  onOpenChange,
  disabled,
}: Props) {
  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)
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
  const scanned = useScanned(engine, linkLike(query) ? query.trim() : undefined, contacts)
  const open = focused || query !== ""
  const frame = useSafeAreaFrame()
  const insets = useSafeAreaInsets()

  useEffect(() => onOpenChange(open), [open, onOpenChange])

  const registered = lookup.kind === "add-offer" ? lookup.tag : undefined
  const payees = intent
    ? payeesOf(intent, { people: contacts, matches: found.people, recent, registered })
    : []
  const offers = intent && !withdrawal ? offersOf(intent, payees, shownAmount(intent.amount)) : []
  const toL1Wallets =
    intent?.kind !== "send"
      ? []
      : intent.tag
      ? l1WalletsNamed(l1Wallets, intent.tag)
      : withdrawal
      ? l1Wallets
      : []
  const matched = found.people.length + found.activity.length + found.actions.length > 0
  const registry = registryRow({
    query,
    intent,
    offered: offers.length + toL1Wallets.length > 0,
    matched,
    lookup,
  })

  const leave = () => {
    setQuery("")
    setFocused(false)
    Keyboard.dismiss()
  }
  const leaveTo = (next: () => void) => {
    leave()
    next()
  }
  const take = (offer: Offer) => {
    if (!intent) return
    leave()
    if (intent.kind === "send") onPay({ kind: "tag", tag: offer.tag, amount: intent.amount })
    else onRequest(intent.amount)
  }
  const go = (next: ScanNext) => {
    leave()
    if (next.kind === "send") onSend(next.tag)
    else if (next.kind === "contact") onOpen(next.contact)
  }
  const withdraw = (l1Wallet: EngineL1Wallet) => {
    if (!intent) return
    leave()
    onPay({ kind: "address", address: l1Wallet.address, amount: intent.amount })
  }
  const submit = () => {
    const target = enterTarget(intent, offers)
    const l1Wallet = intent?.tag ? l1WalletSpelled(l1Wallets, intent.tag) : undefined
    if (target) take(target)
    // A tag being looked up may yet be offered, and it wins over a wallet's name.
    else if (lookup.kind === "looking-up") return
    else if (l1Wallet) withdraw(l1Wallet)
    else if (scanned?.kind === "send" || scanned?.kind === "contact") go(scanned)
  }

  const results = open && (
    <ScrollView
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
      {intent &&
        toL1Wallets.map((l1Wallet, index) => (
          <IntentRow
            key={l1Wallet.address}
            announce={offers.length === 0 && index === 0}
            icon={ICONS.send}
            title={fill(withdrawal ? searchCopy.withdrawToL1Wallet : searchCopy.sendToL1Wallet, {
              amount: shownAmount(intent.amount),
              name: l1WalletTitle(l1Wallet),
            })}
            subtitle={
              l1Wallet.name
                ? shortAddress(l1Wallet.address)
                : fill(withdrawCopy.l1Wallet, { network: networkName() })
            }
            onPress={() => withdraw(l1Wallet)}
          />
        ))}
      {scanned && <LinkRow next={scanned} onGo={go} />}
      {!intent && (
        <PeopleSection
          people={found.people}
          onOpen={(contact) => leaveTo(() => onOpen({ tag: contact.tag }))}
        />
      )}
      {registry === "lookup" && (
        <LookupRow
          lookup={lookup}
          reports={engine.reports}
          onOpen={(person) => leaveTo(() => onOpen(person))}
        />
      )}
      {registry === "noResults" && <ListRow size="large" title={copy.noResults} announce />}
      <ActivitySection
        items={found.activity}
        now={now}
        onOpen={(item) => leaveTo(() => onDetail(item))}
      />
      <PagesSection
        actions={found.actions}
        labelled={typed}
        onOpen={(action) => leaveTo(() => onAction(action))}
      />
    </ScrollView>
  )

  return (
    <SearchField
      value={query}
      onChangeText={setQuery}
      focused={focused}
      onFocusChange={setFocused}
      label={copy.label}
      placeholder={copy.placeholder}
      cancel={open ? { label: copy.cancel, onPress: leave } : undefined}
      onSubmit={submit}
      fill={
        frame.height - insets.top - layout.topBarInset - size.iconButton - insets.bottom - space[24]
      }
      disabled={disabled}
      results={results}
    />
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
    if (!link) return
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

/** The pages a query names. With no query, every page, under no heading. */
function PagesSection({
  actions,
  labelled,
  onOpen,
}: {
  actions: readonly SearchAction[]
  labelled: boolean
  onOpen(action: SearchAction): void
}) {
  if (actions.length === 0) return null
  return (
    <>
      {labelled && <GroupLabel>{copy.sections.actions}</GroupLabel>}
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

const styles = StyleSheet.create({ results: { gap: space[4] } })
