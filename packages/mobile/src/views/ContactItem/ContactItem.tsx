import type { EngineContact } from "@obsidion/mobile-engine/protocol"
import { Avatar, ListRow } from "@obsidion/mobile-ds"
import { rowWords } from "../../logic/contacts/contacts"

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
