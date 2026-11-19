import type { EngineContacts } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import { Disc, HintRow, ListRow, MoreButton, size, space, Text } from "@obsidion/mobile-ds"
import { recentOf } from "../../logic/contacts/contacts"
import { ContactItem } from "../ContactItem/ContactItem"
import { shownVariant } from "../PaylinkInfoSheet/PaylinkInfoSheet"
import { copy } from "./SendScreen.copy"

/** How many people Send offers, as the web's. */
const RECENT = 4

/** The Send page: a paylink, or someone recent, the top bar's search, or Contacts finds. */
export function SendScreen({
  contacts,
  voucher,
  onPaylink,
  onExplain,
  onPick,
  onAll,
}: {
  contacts?: EngineContacts
  /** Whether a paylink made now can carry a voucher; undefined while the page checks. */
  voucher?: boolean
  onPaylink(): void
  onExplain(): void
  /** Pays a recent contact. */
  onPick(tag: string): void
  onAll(): void
}) {
  const recent = recentOf(contacts, RECENT)
  // The list and View all show once the page has read the book, so neither moves under a finger.
  const ready = !!contacts?.complete
  const shown = shownVariant(voucher)
  return (
    <>
      <Text variant="page" accessibilityRole="header">
        {copy.title}
      </Text>
      <View style={styles.paylink}>
        <ListRow
          leading={<Disc icon="link" size={size.optionMark} shape="tile" />}
          title={copy.paylink}
          subtitle={{ variants: copy.paylinkLine, shown }}
          accessibilityLabel={copy.paylink}
          accessibilityHint={shown === undefined ? undefined : copy.paylinkLine[shown]}
          onPress={onPaylink}
        />
        <HintRow label={copy.howto} action={copy.open} onPress={onExplain} />
      </View>
      <View style={styles.recent}>
        <View style={styles.head}>
          <Text variant="section" accessibilityRole="header">
            {copy.recent}
          </Text>
          {ready && <MoreButton label={copy.viewAll} onPress={onAll} />}
        </View>
        {recent.length > 0 ? (
          recent.map((contact) => (
            <ContactItem key={contact.tag} contact={contact} onPress={() => onPick(contact.tag)} />
          ))
        ) : (
          <View style={styles.empty}>
            {ready && (
              <Text tone="secondary" align="center">
                {copy.empty}
              </Text>
            )}
          </View>
        )}
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  paylink: { gap: space[12] },
  recent: { gap: space[8] },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: space[4],
  },
  empty: { minHeight: size.emptyList, justifyContent: "center" },
})
