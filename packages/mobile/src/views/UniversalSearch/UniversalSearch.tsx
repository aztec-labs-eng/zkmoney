import type { ActivityItem, EngineContact, EngineReply } from "@obsidion/mobile-engine/protocol"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/search/search.copy"
import { linkLike, searchResults, type SearchAction } from "@obsidion/wallet-features/search/search"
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
import type { Person } from "../../logic/contacts/contacts"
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
  activity: readonly ActivityItem[]
  /** The account's own tag, which the search never offers. */
  ownTag?: string
  /** Opens someone the search found. */
  onOpen(person: Person): void
  /** Opens Send with a tag in its search, as a pasted pay link asks. */
  onSend(tag: string): void
  /** Opens the pay sheet for a typed send. */
  onPay(tag: string, amount: string): void
  onDetail(item: ActivityItem): void
  onAction(action: SearchAction): void
  /** Whether the search is open: focused, or holding a query. */
  onOpenChange(open: boolean): void
  /** The field takes no typing, while no account is open to search for. */
  disabled?: boolean
}

/** The top bar's search: people, activity and pages, a typed send, and a pasted link or code. */
export function UniversalSearch({
  engine,
  contacts,
  activity,
  ownTag,
  onOpen,
  onSend,
  onPay,
  onDetail,
  onAction,
  onOpenChange,
  disabled,
}: Props) {
  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)
  const [reading, setReading] = useState<{ text: string; reply: EngineReply<"readScan"> }>()
  const now = Date.now()
  const shown = activity.map((item) => ({ ...item, status: rowView(item).status?.label }))
  const found = searchResults(query, { people: contacts, activity: shown }, now)
  const { intent } = found
  const link = linkLike(query) ? query.trim() : undefined
  const tagLike = intent !== undefined || query.trim().startsWith("@")
  // The registry is asked for one word only: a typed send's tag, or a query that could be a tag.
  const lookupQuery = intent?.tag ?? (link || /\s/.test(query.trim()) ? "" : query)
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
  // A typed send goes to the contact its tag names, else to each contact or registry tag it matches.
  const exact = intent && contacts.find((c) => c.tag === intent.tag)
  const payees: Payee[] = !intent
    ? []
    : exact
    ? [exact]
    : [...found.people, ...(lookup.kind === "add-offer" ? [{ tag: lookup.tag }] : [])]
  const pay = (to: Payee) => {
    if (!intent) return
    leave()
    onPay(to.tag, intent.amount)
  }
  const go = (scanned: ScanNext) => {
    leave()
    if (scanned.kind === "send") onSend(scanned.tag)
    else if (scanned.kind === "contact") onOpen(scanned.contact)
  }
  const submit = () => {
    if (payees[0]) pay(payees[0])
    else if (next?.kind === "send" || next?.kind === "contact") go(next)
  }
  const matched = found.people.length + found.activity.length + found.actions.length > 0
  // The registry's row shows for a tag, or when nothing here matched; a word it lacks is no result.
  const lookupShown = payees.length === 0 && (tagLike || !matched)
  const missing = lookup.kind === "none" || (lookup.kind === "not-found" && !tagLike)

  const results = open && (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={styles.results}
    >
      {intent &&
        payees.map((to) => (
          <SendRow
            key={to.tag}
            title={fmt(copy.send, { amount: shownAmount(intent.amount), tag: to.tag })}
            subtitle={to.name || undefined}
            onPress={() => pay(to)}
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
      {lookupShown && !link && missing && <ListRow size="large" title={copy.noResults} announce />}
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
      {found.actions.length > 0 && <GroupLabel>{copy.sections.actions}</GroupLabel>}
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
      return <SendRow title={fmt(copy.sendTo, { tag: next.tag })} onPress={() => onGo(next)} />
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

/** Whom a typed send can go to: a contact, or a tag the registry found. */
type Payee = { tag: string; name?: string }

function SendRow({
  title,
  subtitle,
  onPress,
}: {
  title: string
  subtitle?: string
  onPress(): void
}) {
  return (
    <ListRow
      size="large"
      leading={<Disc icon={ICONS.send} tone="control" size={size.avatar} />}
      title={title}
      subtitle={subtitle}
      announce
      onPress={onPress}
    />
  )
}

const styles = StyleSheet.create({ results: { gap: space[4] } })
