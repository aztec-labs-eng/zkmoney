import { useNavigate } from "react-router-dom"
import { useContactsDirectory, type ContactRow as DirectoryRow } from "@obsidion/front-core"
import { ContactRow, GradientText, avatarColors } from "@obsidion/web-ds"
import emptyArt from "../../assets/contacts/empty-contacts.webp"
import { MessagingBanner } from "../../platform/xmtp/MessagingBanner"

function ContactGroup({ label, contacts }: { label: string; contacts: DirectoryRow[] }) {
  const navigate = useNavigate()
  return (
    <div className="ww-contacts__section">
      <span className="ww-contacts__label">{label}</span>
      <div className="ww-contacts__group">
        {contacts.map((c) => (
          <ContactRow
            key={c.id}
            tag={c.tag}
            name={c.name}
            isL1={c.addressKind === "ethereum-l1"}
            colors={avatarColors(c.tag)}
            onClick={() => navigate(`/contacts/${encodeURIComponent(c.id)}`)}
          />
        ))}
      </div>
    </div>
  )
}

/** Contacts directory panel. Search / add-by-tag lives in the top-bar TagSearchBar. */
export function ContactsScreen() {
  const { contacts } = useContactsDirectory()
  // including scaffold for the recent contacts, not implemented here.
  // const recent = contacts.slice(0, 3)

  return (
    <div className="ww-panel">
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          Contacts
        </GradientText>
      </div>
      <MessagingBanner />
      {contacts.length === 0 ? (
        <div className="ww-empty">
          <img src={emptyArt} alt="" width={88} height={86} />
          <GradientText size={18} weight={700}>
            No contacts yet
          </GradientText>
          <span>Add contacts by searching for your friends @tags</span>
        </div>
      ) : (
        <div className="ww-panel__scroll">
          {/* <ContactGroup label="Recent contacts" contacts={recent} /> */}
          <ContactGroup label="All contacts" contacts={contacts} />
        </div>
      )}
    </div>
  )
}
