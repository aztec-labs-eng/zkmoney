import { useState } from "react"
import { Keyboard, StyleSheet, View } from "react-native"
import {
  Disc,
  GroupLabel,
  ListRow,
  ScreenHeader,
  SearchField,
  size,
  space,
  Text,
} from "@obsidion/mobile-ds"
import {
  filterContacts,
  RECENT_PEOPLE,
  recentOf,
  typedTag,
  type Person,
} from "../../logic/contacts/contacts"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { ContactItem } from "../ContactItem/ContactItem"
import { LookupRow, useTagLookup } from "../TagSearch/TagSearch"
import { copy } from "./AskScreen.copy"

/**
 * Request money, from Receive: a zk.money user to request money from, picked from the recent ones
 * or found by their @tag, as Send finds them. Someone not on zk.money gets a request link instead.
 * An account whose passkey carries no @tag can't request, and the page says so.
 */
export function AskScreen({
  engine,
  account,
  onBack,
  onPick,
  onRequestLink,
}: {
  engine: EngineClient
  account: WalletAccount
  onBack(): void
  /** Opens their chat with the request sheet over it. */
  onPick(person: Person): void
  /** Opens the request link. */
  onRequestLink(): void
}) {
  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)
  const { contacts } = account
  const all = contacts?.all ?? []
  const lookup = useTagLookup(engine, all, query, account.tag)
  const typed = typedTag(query)
  const people = typed ? filterContacts(all, query) : recentOf(contacts, RECENT_PEOPLE)
  // The list shows once the page has read the book, so nothing moves under a finger.
  const ready = !!contacts?.complete
  const pick = (person: Person) => {
    Keyboard.dismiss()
    onPick(person)
  }
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      {!account.tag ? (
        <Text tone="secondary">{copy.noTag}</Text>
      ) : (
        <>
          {/* The field grows to fill its parent, so its own view keeps it one row tall. */}
          <View>
            <SearchField
              value={query}
              onChangeText={setQuery}
              focused={focused}
              onFocusChange={setFocused}
              label={copy.search}
              placeholder={copy.search}
              clear={{ label: copy.clear, onPress: () => setQuery("") }}
              alone
            />
          </View>
          <View style={styles.people}>
            {!typed && ready && people.length > 0 && (
              <View style={styles.label}>
                <GroupLabel>{copy.recent}</GroupLabel>
              </View>
            )}
            {(typed || ready) &&
              people.map((contact) => (
                <ContactItem
                  key={contact.tag}
                  contact={contact}
                  onPress={() => pick({ tag: contact.tag, address: contact.address })}
                />
              ))}
            {typed && <LookupRow lookup={lookup} reports={engine.reports} onOpen={pick} />}
            {!typed && ready && people.length === 0 && (
              <Text tone="secondary" align="center" style={styles.empty}>
                {copy.empty}
              </Text>
            )}
          </View>
        </>
      )}
      <View style={styles.rest} />
      {!!account.tag && (
        <ListRow
          dashed
          leading={<Disc icon="link" shape="tile" size={size.optionMark} />}
          title={copy.notOn.title}
          subtitle={copy.notOn.line}
          onPress={onRequestLink}
        />
      )}
    </>
  )
}

const styles = StyleSheet.create({
  people: { gap: space[4] },
  label: { paddingHorizontal: space[8], paddingBottom: space[4] },
  empty: { paddingVertical: space[24] },
  rest: { flex: 1 },
})
