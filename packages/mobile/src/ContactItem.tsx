import type { EngineContact } from "@obsidion/mobile-engine/protocol"
import { rowWords } from "./contacts"
import { Avatar, ListRow } from "./ds"

/** A contact in a list, as the web's `ContactRow`: their avatar, their name and their tag. */
export function ContactItem({ contact, onPress }: { contact: EngineContact; onPress(): void }) {
  const { title, subtitle, initial } = rowWords(contact)
  return (
    <ListRow
      size="large"
      leading={<Avatar name={initial} colorKey={contact.tag} />}
      title={title}
      subtitle={subtitle}
      onPress={onPress}
    />
  )
}
