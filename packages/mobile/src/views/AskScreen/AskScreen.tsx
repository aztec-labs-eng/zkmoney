import type { EngineContact } from "@obsidion/mobile-engine/protocol"
import { useState } from "react"
import { Keyboard, StyleSheet, View } from "react-native"
import {
  Avatar,
  Disc,
  GroupLabel,
  ListRow,
  ScreenHeader,
  SearchField,
  size,
  space,
} from "@obsidion/mobile-ds"
import {
  filterContacts,
  recentOf,
  rowWords,
  typedTag,
  type Person,
} from "../../logic/contacts/contacts"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { LookupRow, useTagLookup } from "../TagSearch/TagSearch"
import { copy } from "./AskScreen.copy"

/** How many people Ask for money offers, as Send does. */
const RECENT = 4

/**
 * Ask for money, from Receive: a zk.money user to ask, picked from the recent ones or found by their
 * @tag, as Send finds them. Someone not on zk.money gets a request link instead.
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
  /** Opens the ask sheet for them. */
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
  const people = typed ? filterContacts(all, query) : recentOf(contacts, RECENT)
  const pick = (person: Person) => {
    Keyboard.dismiss()
    onPick(person)
  }
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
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
      <View style={styles.people}>
        {!typed && people.length > 0 && (
          <View style={styles.label}>
            <GroupLabel>{copy.recent}</GroupLabel>
          </View>
        )}
        {people.map((contact) => (
          <PersonRow
            key={contact.tag}
            contact={contact}
            onPress={() => pick({ tag: contact.tag, address: contact.address })}
          />
        ))}
        {typed && <LookupRow lookup={lookup} reports={engine.reports} onOpen={pick} />}
      </View>
      <View style={styles.rest} />
      <ListRow
        dashed
        leading={<Disc icon="link" shape="tile" size={size.optionMark} />}
        title={copy.notOn.title}
        subtitle={copy.notOn.line}
        onPress={onRequestLink}
      />
    </>
  )
}

/** A person to ask: their given name over their @tag, else their @tag. */
function PersonRow({ contact, onPress }: { contact: EngineContact; onPress(): void }) {
  const { title, subtitle, initial } = rowWords(contact)
  return (
    <ListRow
      size="large"
      leading={<Avatar name={initial} />}
      title={title}
      subtitle={subtitle}
      onPress={onPress}
    />
  )
}

const styles = StyleSheet.create({
  people: { gap: space[4] },
  label: { paddingHorizontal: space[8], paddingBottom: space[4] },
  rest: { flex: 1 },
})
