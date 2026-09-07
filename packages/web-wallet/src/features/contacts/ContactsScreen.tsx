import { useMemo } from "react"
import { useNavigate } from "react-router-dom"
import {
  recentContacts,
  useContactsDirectory,
  type ContactRow as DirectoryRow,
} from "@obsidion/front-core"
import { ContactRow, GradientText, GlassCircleButton, Icon, avatarColors } from "@obsidion/web-ds"
import { PhoneIcon } from "../../ui/PhoneIcon"
import { useShellActions } from "../../ui/AppShell"
import { usePhoneLayout } from "../../ui/usePhoneLayout"
import { useBack } from "../../ui/hooks"
import { TagSearchBar } from "./TagSearchBar"
import { useContactActivity } from "./useContactActivity"
import emptyArt from "../../assets/contacts/empty-contacts.webp"
import { MessagingBanner } from "../../platform/xmtp/MessagingBanner"

function ContactGroup({ label, contacts, phone }: {
  label: string
  contacts: DirectoryRow[]
  phone: boolean
}) {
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
            avatarStyle={phone ? { fontSize: 28, fontWeight: 500 } : undefined}
            trailing={phone ? <PhoneIcon name="chevron-right" size={16} color="#bfc2d7" /> : undefined}
            onClick={() => navigate(`/contacts/${encodeURIComponent(c.id)}`)}
          />
        ))}
      </div>
    </div>
  )
}

/** The phone owns its header and shared search; desktop keeps the shell search. */
export function ContactsScreen() {
  const { contacts } = useContactsDirectory()
  const phone = usePhoneLayout()
  const { openScanner, openShareTag, scannerAvailable } = useShellActions()
  const back = useBack("/")
  const sources = useContactActivity(phone)
  const recent = useMemo(() => recentContacts(contacts, sources), [contacts, sources])

  return (
    <div className="ww-panel ww-contacts">
      <div className="ww-panel__head ww-contacts__head">
        {phone && (
          <button type="button" className="zkm-btn-reset zkm-pressable ww-contacts__back" aria-label="Back" onClick={back}>
            <span className="zkm-glass-circle zkm-glass-circle--faint ww-contacts__back-disc">
              <PhoneIcon name="arrow-left" size={24} color="#fff" />
            </span>
          </button>
        )}
        <GradientText size={24} weight={700}>
          Contacts
        </GradientText>
        {phone && (
          <div className="ww-contacts__head-actions">
            <button type="button" className="zkm-btn-reset ww-iconbtn" aria-label="Share @tag" onClick={openShareTag}>
              <Icon name="qr-code" size={24} />
            </button>
            {scannerAvailable && (
              <button type="button" className="zkm-btn-reset ww-iconbtn" aria-label="Scan QR code" onClick={openScanner}>
                <Icon name="scan" size={24} />
              </button>
            )}
          </div>
        )}
      </div>
      {phone && (
        <div className="ww-contacts__search">
          <TagSearchBar />
        </div>
      )}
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
          {phone && recent.length > 0 && <ContactGroup label="Recent contacts" contacts={recent} phone={phone} />}
          <ContactGroup label="All contacts" contacts={contacts} phone={phone} />
        </div>
      )}
    </div>
  )
}
