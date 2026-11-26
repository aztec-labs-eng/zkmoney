import type { ActivityItem, EngineContact, EngineReply } from "@obsidion/mobile-engine/protocol"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/search/search.copy"
import {
  type Intent,
  linkLike,
  searchResults,
  type SearchAction,
} from "@obsidion/wallet-features/search/search"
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
import { ActivityItemRow } from "../ActivityItemRow/ActivityItemRow"
import { ContactItem } from "../ContactItem/ContactItem"
import { copy as scanCopy } from "../ScanScreen/ScanScreen.copy"
import { LookupRow, useTagLookup } from "../TagSearch/TagSearch"

const ICONS: Record<SearchAction, IconName> = {
  send: "arrow-up-right-bold",
  receive: "arrow-down-left-bold",
  scan: "qr-code",
  contacts: "person",
  activity: "history-clock",
  settings: "settings",
}

interface Props {
  engine: EngineClient
  contacts: readonly EngineContact[]
  /** The tags the account last paid or was paid by, newest first; absent until they are read. */
  recent?: readonly string[]
  activity: readonly ActivityItem[]
  /** The account's own tag, which the search never offers. */
  ownTag?: string
  /** Opens someone the search found. */
  onOpen(person: Person): void
  /** Opens Send with a tag in its search, as a pasted pay link asks. */
  onSend(tag: string): void
  /** Opens the pay sheet for a typed send. */
  onPay(tag: string, amount: string): void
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
  const [reading, setReading] = useState<{ text: string; reply: EngineReply<"readScan"> }>()
  const now = Date.now()
  const shown = query.trim()
    ? activity.map((item) => ({ ...item, status: rowView(item).status?.label }))
    : []
  const people = recent
    ? [
        ...recent.flatMap((tag) => contacts.filter((c) => c.tag === tag)),
        ...contacts.filter((c) => !recent.includes(c.tag)),
      ]
    : contacts
  const found = searchResults(query, { people, activity: shown }, now)
  const { intent } = found
  const link = linkLike(query) ? query.trim() : undefined
  const tagLike = intent?.tag !== undefined || query.trim().startsWith("@")
  const matched = found.people.length + found.activity.length + found.actions.length > 0
  // The registry is asked for a typed send's tag or one word, with or without its @.
  const oneWord = !link && !/\s/.test(query.trim())
  const lookupQuery = intent?.tag ?? (oneWord ? query : "")
  const lookup = useTagLookup(engine, contacts, lookupQuery, ownTag)
  const open = focused || query !== ""
  const frame = useSafeAreaFrame()
  const insets = useSafeAreaInsets()

  useEffect(() => onOpenChange(open), [open, onOpenChange])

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
  const next = reading && reading.text === link ? afterScan(reading.reply, contacts) : undefined

  const leave = () => {
    setQuery("")
    setFocused(false)
    Keyboard.dismiss()
  }
  // A typed tag names the contact it equals, else the registry's tag and the contacts it matches.
  // A tag typed with its @ is exact, so the registry's tag comes first.
  const exact = contacts.find((c) => c.tag === intent?.tag)
  const registered = lookup.kind === "add-offer" ? [{ tag: lookup.tag }] : []
  const named: Payee[] =
    intent?.tag === undefined
      ? recent
        ? found.people
        : []
      : exact
      ? [exact]
      : query.includes(`@${intent.tag}`)
      ? [...registered, ...found.people]
      : [...found.people, ...registered]
  const offers = intent ? offersOf(intent, named) : []
  const take = (offer: Offer) => {
    if (!intent) return
    leave()
    if (intent.kind === "send") onPay(offer.tag, intent.amount)
    else onRequest(intent.amount)
  }
  const go = (scanned: ScanNext) => {
    leave()
    if (scanned.kind === "send") onSend(scanned.tag)
    else if (scanned.kind === "contact") onOpen(scanned.contact)
  }
  // Enter pays only the tag typed, never a suggestion or a look-alike; every request row is alike.
  const target = intent?.kind === "send" ? offers.find((o) => o.tag === intent.tag) : offers[0]
  const submit = () => {
    if (target) take(target)
    else if (next?.kind === "send" || next?.kind === "contact") go(next)
  }
  // The registry's row shows for a tag it found, a typed tag, or when nothing here matched; a word
  // it lacks is no result.
  const lookupShown = offers.length === 0 && (tagLike || !matched || lookup.kind === "add-offer")
  const missing = lookup.kind === "none" || (lookup.kind === "not-found" && !tagLike)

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
          icon={offer.icon}
          title={offer.title}
          subtitle={givenName({ tag: offer.tag, name: offer.name ?? "" })}
          onPress={() => take(offer)}
        />
      ))}
      {next && <LinkRow next={next} onGo={go} />}
      {!intent && found.people.length > 0 && <GroupLabel>{copy.sections.people}</GroupLabel>}
      {!intent &&
        found.people.map((contact) => (
          <ContactItem
            key={contact.tag}
            contact={contact}
            onPress={() => {
              leave()
              onOpen({ tag: contact.tag })
            }}
          />
        ))}
      {lookupShown && !link && !missing && (
        <LookupRow
          lookup={lookup}
          onOpen={(person) => {
            leave()
            onOpen(person)
          }}
        />
      )}
      {lookupShown && !link && missing && !matched && (
        <ListRow size="large" title={copy.noResults} announce />
      )}
      {found.activity.length > 0 && <GroupLabel>{copy.sections.activity}</GroupLabel>}
      {found.activity.map((item) => (
        <ActivityItemRow
          key={item.id}
          item={item}
          now={now}
          onOpen={(opened) => {
            leave()
            onDetail(opened)
          }}
        />
      ))}
      {found.actions.length > 0 && query.trim() !== "" && (
        <GroupLabel>{copy.sections.actions}</GroupLabel>
      )}
      {found.actions.map((action) => (
        <ListRow
          key={action}
          size="large"
          leading={<Disc icon={ICONS[action]} tone="control" size={size.avatar} />}
          title={copy.actions[action].title}
          onPress={() => {
            leave()
            onAction(action)
          }}
        />
      ))}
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

/** Whom a typed tag names: a contact, or a tag the registry found. */
type Payee = { tag: string; name?: string }

/** A row a typed send or request offers. A request makes a link anyone can pay, whoever it names. */
type Offer = Payee & { icon: IconName; title: string }

function offersOf({ kind, amount }: Intent, named: readonly Payee[]): Offer[] {
  const shown = shownAmount(amount)
  if (kind === "send") {
    const title = (tag: string) => fmt(copy.send, { amount: shown, tag })
    return named.map((to) => ({ ...to, icon: ICONS.send, title: title(to.tag) }))
  }
  if (named.length === 0)
    return [{ tag: "", icon: ICONS.receive, title: fmt(copy.request, { amount: shown }) }]
  const title = (tag: string) => fmt(copy.requestFrom, { amount: shown, tag })
  return named.map((from) => ({ ...from, icon: ICONS.receive, title: title(from.tag) }))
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
