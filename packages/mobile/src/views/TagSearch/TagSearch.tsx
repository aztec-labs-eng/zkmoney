import type { EngineContact } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import { Keyboard, StyleSheet } from "react-native"
import { Announced, Disc, GradientSpinner, ListRow, SearchField, size } from "@obsidion/mobile-ds"
import {
  asksRegistry,
  filterContacts,
  lookupOf,
  type Lookup,
  type Person,
} from "../../logic/contacts/contacts"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { failureWords } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import { afterFindTag, type TagCheck } from "../../logic/pay/pay"
import { ContactItem } from "../ContactItem/ContactItem"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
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
  /** Opens Contacts from a row under what the search found. Contacts' own field has none. */
  onAll?(): void
  onFocusChange?(focused: boolean): void
  /** Contacts' own field: no button beside it. */
  alone?: boolean
  /** The field takes no typing, while no account is open to search for. */
  disabled?: boolean
}

/** Whoever the registry names for a typed tag the book lacks, asked once the user stops typing. */
export function useTagLookup(
  engine: EngineClient,
  contacts: readonly EngineContact[],
  query: string,
  ownTag: string | undefined,
): Lookup {
  const [looked, setLooked] = useState(CHECKING)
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
  }, [engine, typed, asks])

  return lookupOf(contacts, query, ownTag, looked)
}

/** The web's @tag search: the contacts it matches, then whoever the registry finds for the tag. */
export function TagSearch({
  engine,
  contacts,
  ownTag,
  onOpen,
  onAll,
  onFocusChange,
  alone,
  disabled,
}: Props) {
  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)
  const lookup = useTagLookup(engine, contacts, query, ownTag)

  useEffect(() => onFocusChange?.(focused), [focused, onFocusChange])
  useEffect(() => () => onFocusChange?.(false), [onFocusChange])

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
      placeholder={alone ? copy.placeholderAlone : copy.placeholder}
      alone={alone}
      disabled={disabled}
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
            <LookupRow lookup={lookup} onOpen={open} />
            {onAll && (
              <ListRow
                size="large"
                leading={<Disc icon="person" tone="control" size={size.avatar} />}
                title={copy.all.title}
                subtitle={copy.all.subtitle}
                onPress={() => {
                  leave()
                  onAll()
                }}
              />
            )}
          </>
        )
      }
    />
  )
}

export function LookupRow({ lookup, onOpen }: { lookup: Lookup; onOpen(person: Person): void }) {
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
          title={copy.notFound.title}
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
      return (
        <ListRow size="large">
          <Announced tone="bad" style={styles.failure}>
            {failureWords(lookup.failure, failureCopy)}
          </Announced>
        </ListRow>
      )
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

const styles = StyleSheet.create({ failure: { flex: 1 } })
