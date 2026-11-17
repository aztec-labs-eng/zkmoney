import type { EngineAccount, EngineContact } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import { Card, EmptyState, GroupLabel, layer, ScreenHeader, space } from "@obsidion/mobile-ds"
import { recentOf, type Person } from "../../logic/contacts/contacts"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { ContactItem } from "../ContactItem/ContactItem"
import { TagSearch } from "../TagSearch/TagSearch"
import { copy } from "./ContactsScreen.copy"

/** How many recent contacts the page lists, as the web's. */
const RECENT = 3

/** The web's phone Contacts: its own head and search, then the recent and all contacts. */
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
      <GroupLabel>{label}</GroupLabel>
      <Card tone="surface" padding={space[12]} style={styles.group}>
        {contacts.map((contact) => (
          <ContactItem
            key={contact.tag}
            contact={contact}
            onPress={() => onOpen({ tag: contact.tag })}
          />
        ))}
      </Card>
    </View>
  )
}

const styles = StyleSheet.create({
  // The results open over the groups below.
  search: { flexDirection: "row", zIndex: layer.raised },
  section: { gap: space[8] },
  group: { gap: space[16] },
})
