import type { EngineContact } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import { EmptyState, layer, ScreenHeader, space, Text } from "@obsidion/mobile-ds"
import copy from "@obsidion/wallet-features/contacts/ContactsScreen/ContactsScreen.copy"
import { recentOf, type Person } from "../../logic/contacts/contacts"
import type { EngineClient, WalletAccount } from "../../logic/engineClient/engineClient"
import { ContactItem } from "../ContactItem/ContactItem"
import { NonContactRequestsEntry } from "../NonContactRequests/NonContactRequests"
import { TagSearch } from "../TagSearch/TagSearch"
import { copy as own } from "./ContactsScreen.copy"

/** How many recent contacts the page lists, as the web's. */
const RECENT = 3

/**
 * Contacts: its own head and search, the entry to the requests from people outside them, then the
 * recent and all contacts.
 */
export function ContactsScreen({
  engine,
  account,
  onBack,
  onOpen,
  onRequests,
}: {
  engine: EngineClient
  account: WalletAccount
  onBack(): void
  onOpen(person: Person): void
  /** Opens the requests from people outside the contacts. */
  onRequests(): void
}) {
  const { contacts } = account
  const all = contacts?.all ?? []
  const recent = recentOf(contacts, RECENT)
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={own.back} onBack={onBack} />
      <View style={styles.search}>
        <TagSearch engine={engine} contacts={all} ownTag={account.tag} onOpen={onOpen} />
      </View>
      <NonContactRequestsEntry account={account} onPress={onRequests} />
      {contacts?.complete && all.length === 0 ? (
        <EmptyState icon="person" title={copy.emptyTitle} body={copy.emptyBody} />
      ) : (
        <>
          {recent.length > 0 && <Group label={own.recent} contacts={recent} onOpen={onOpen} />}
          {all.length > 0 && <Group label={copy.sections.all} contacts={all} onOpen={onOpen} />}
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
