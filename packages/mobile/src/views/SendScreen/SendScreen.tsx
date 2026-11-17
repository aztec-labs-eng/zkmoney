import type { EngineContacts } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import { Card, Disc, Divider, HintRow, ListRow, size, space, Text, TextButton } from "@obsidion/mobile-ds"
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
    <Card style={styles.panel}>
      <Text variant="title" align="center" accessibilityRole="header">
        {copy.title}
      </Text>
      <View style={styles.paylink}>
        <ListRow
          leading={<Disc icon="link" size={size.optionMark} />}
          title={copy.paylink}
          subtitle={{ variants: copy.paylinkLine, shown }}
          accessibilityLabel={copy.paylink}
          accessibilityHint={shown === undefined ? undefined : copy.paylinkLine[shown]}
          onPress={onPaylink}
        />
        <HintRow label={copy.howto} action={copy.open} onPress={onExplain} />
      </View>
      <Divider label={copy.or} />
      <View style={styles.recent}>
        <Text variant="captionMed" tone="secondary">
          {copy.recent}
        </Text>
        {recent.length > 0 ? (
          <Card tone="surface" padding={space[12]} style={styles.group}>
            {recent.map((contact) => (
              <ContactItem
                key={contact.tag}
                contact={contact}
                onPress={() => onPick(contact.tag)}
              />
            ))}
          </Card>
        ) : (
          <View style={styles.empty}>
            {ready && (
              <Text variant="captionMed" tone="secondary">
                {copy.empty}
              </Text>
            )}
          </View>
        )}
        {ready && (
          <View style={styles.all}>
            <TextButton label={copy.viewAll} onPress={onAll} />
          </View>
        )}
      </View>
    </Card>
  )
}

const styles = StyleSheet.create({
  panel: {
    flex: 1,
    gap: space[24],
    paddingHorizontal: space[16],
    paddingTop: space[24],
    paddingBottom: space[40],
  },
  paylink: { gap: space[12] },
  recent: { gap: space[8] },
  group: { gap: space[16] },
  empty: { minHeight: size.emptyList, justifyContent: "center" },
  all: { alignItems: "center", paddingTop: space[8] },
})
