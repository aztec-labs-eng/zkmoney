import type { EngineContact } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import { Keyboard } from "react-native"
import { Disc, GradientSpinner, ListRow, SearchField, size } from "@obsidion/mobile-ds"
import {
  asksRegistry,
  filterContacts,
  lookupOf,
  type Lookup,
  type Person,
} from "../../logic/contacts/contacts"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { afterFindTag, type TagCheck } from "../../logic/pay/pay"
import type { Reports } from "../../logic/report/report"
import { ContactItem } from "../ContactItem/ContactItem"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./TagSearch.copy"

/** A tag is looked up once the user stops typing. */
const LOOKUP_AFTER_MS = 400
const CHECKING: TagCheck = { status: "checking" }

interface Props {
  engine: EngineClient
  contacts: readonly EngineContact[]
  /** The account's own tag, which the search never offers. */
  ownTag?: string
  /** Opens someone the search found. */
  onOpen(person: Person): void
}

/** A search's lookup, and `retry`, which asks the registry again after a lookup failed. */
export type LiveLookup = Lookup & { retry(): void }

/** Whoever the registry names for a typed tag the book lacks, asked once the user stops typing. */
export function useTagLookup(
  engine: EngineClient,
  contacts: readonly EngineContact[],
  query: string,
  ownTag: string | undefined,
): LiveLookup {
  const [looked, setLooked] = useState(CHECKING)
  const [tries, setTries] = useState(0)
  const typed = query.trim()
  const asks = asksRegistry(contacts, query, ownTag)

  useEffect(() => {
    if (!asks) return
    setLooked(CHECKING)
    let current = true
    const timer = setTimeout(() => {
      void engine.request("findTag", { tag: typed }).then((reply) => {
        if (current) setLooked(afterFindTag(reply, typed))
      })
    }, LOOKUP_AFTER_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [engine, typed, asks, tries])

  return { ...lookupOf(contacts, query, ownTag, looked), retry: () => setTries((n) => n + 1) }
}

/** Contacts' @tag search: the contacts it matches, then whoever the registry finds for the tag. */
export function TagSearch({ engine, contacts, ownTag, onOpen }: Props) {
  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)
  const lookup = useTagLookup(engine, contacts, query, ownTag)

  const leave = () => {
    setQuery("")
    Keyboard.dismiss()
  }
  const open = (person: Person) => {
    leave()
    onOpen(person)
  }
  const matches = filterContacts(contacts, query)
  const shown = focused && (matches.length > 0 || lookup.kind !== "none")

  return (
    <SearchField
      value={query}
      onChangeText={setQuery}
      focused={focused}
      onFocusChange={setFocused}
      label={copy.label}
      placeholder={copy.placeholder}
      alone
      results={
        shown && (
          <>
            {matches.map((contact) => (
              <ContactItem
                key={contact.tag}
                contact={contact}
                onPress={() => open({ tag: contact.tag })}
              />
            ))}
            <LookupRow lookup={lookup} reports={engine.reports} onOpen={open} />
          </>
        )
      }
    />
  )
}

export function LookupRow({
  lookup,
  reports,
  onOpen,
}: {
  lookup: LiveLookup
  reports: Reports
  onOpen(person: Person): void
}) {
  switch (lookup.kind) {
    case "none":
      return null
    case "add-offer": {
      const { tag, address } = lookup
      return (
        <ListRow
          size="large"
          leading={<Disc icon="user-follow" tone="control" size={size.avatar} />}
          title={`@${tag}`}
          subtitle={copy.found.subtitle}
          aside={copy.found.aside}
          announce
          accessibilityLabel={fill(copy.found.open, { tag })}
          onPress={() => onOpen({ tag, address })}
        />
      )
    }
    case "not-found":
      return (
        <ListRow
          size="large"
          leading={<Disc icon="user-unfollow" tone="control" size={size.avatar} />}
          title={fill(copy.notFound.title, { tag: lookup.tag })}
          subtitle={copy.notFound.lead}
          announce
        />
      )
    case "not-upgraded":
      return (
        <ListRow
          size="large"
          leading={<Disc icon="user-unfollow" tone="control" size={size.avatar} />}
          title={fill(copy.notUpgraded.title, { tag: lookup.tag })}
          subtitle={copy.notUpgraded.lead}
          announce
        />
      )
    case "failed":
      return <FailureMessage failure={lookup.failure} reports={reports} onRetry={lookup.retry} />
    case "looking-up":
      return (
        <ListRow
          size="large"
          leading={<GradientSpinner size={size.avatar} />}
          title={copy.lookingUp}
          accessibilityLabel={copy.lookingUp}
        />
      )
  }
}
