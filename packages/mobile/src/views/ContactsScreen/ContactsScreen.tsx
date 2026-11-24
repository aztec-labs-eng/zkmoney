import type { EngineAccount, EngineContact } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import { EmptyState, layer, ScreenHeader, space, Text } from "@obsidion/mobile-ds"
import copy from "@obsidion/wallet-features/contacts/ContactsScreen/ContactsScreen.copy"
import { recentOf, type Person } from "../../logic/contacts/contacts"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { ContactItem } from "../ContactItem/ContactItem"
import { TagSearch } from "../TagSearch/TagSearch"

/** How many recent contacts the page lists, as the web's. */
const RECENT = 3

/** Contacts: its own head and search, then the recent and all contacts. */
export function ContactsScreen({
  engine,
  account,
  onBack,
  onOpen,
}: {
  engine: EngineClient
  account: EngineAccount
  onBack(): void
  onOpen(person: Person): void
}) {
  const { contacts } = account
  const all = contacts?.all ?? []
  const recent = recentOf(contacts, RECENT)
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      <View style={styles.search}>
        <TagSearch engine={engine} contacts={all} ownTag={account.tag} onOpen={onOpen} alone />
      </View>
      {contacts?.complete && all.length === 0 ? (
        <EmptyState art="contacts" title={copy.emptyTitle} body={copy.emptyBody} />
      ) : (
        <>
          {recent.length > 0 && <Group label={copy.recent} contacts={recent} onOpen={onOpen} />}
          {all.length > 0 && <Group label={copy.all} contacts={all} onOpen={onOpen} />}
        </>
      )}
    </>
  )
}

function Group({
  label,
  contacts,
  onOpen,
}: {
  label: string
  contacts: readonly EngineContact[]
  onOpen(person: Person): void
}) {
  return (
    <View style={styles.section}>
      <Text variant="section" accessibilityRole="header" style={styles.label}>
        {label}
      </Text>
      {contacts.map((contact) => (
        <ContactItem
          key={contact.tag}
          contact={contact}
          onPress={() => onOpen({ tag: contact.tag })}
        />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  // The results open over the groups below.
  search: { flexDirection: "row", zIndex: layer.raised },
  section: { gap: space[4] },
  label: { marginBottom: space[8] },
})
