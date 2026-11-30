import { useMemo } from "react"
import { useNavigate } from "react-router-dom"
import {
  recentContacts,
  type ContactActivitySources,
  type ContactRow as DirectoryRow,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { contactBook, useContactDirectory } from "../../../session/contacts"
import {
  ContactRow,
  GradientText,
  Icon,
  RowChevron,
  StatusBadge,
  TopNavIconButton,
  avatarColors,
} from "@obsidion/web-ds"
import { PhoneIcon } from "../../parts/PhoneIcon"
import { useShellActions } from "../../shell/AppShell/AppShell"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { useBack } from "../../parts/hooks"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { shownContactName, shownContactTag } from "@obsidion/wallet-features/contacts/contactsView"
import { TagSearchBar } from "../TagSearchBar"
import {
  contactListFlowDeps,
  openContactListFlow,
} from "@obsidion/wallet-features/flows/contacts/contactListFlow"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { useSession } from "../../../session/session"
import emptyArt from "../../../assets/contacts/empty-contacts.webp"
import { MessagingBanner } from "../../../platform/xmtp/MessagingBanner"
import { NonContactRequestsEntry } from "../../requests/NonContactRequestsScreen"
import styles from "./ContactsScreen.module.css"
import copy from "@obsidion/wallet-features/contacts/ContactsScreen/ContactsScreen.copy"

const NO_SOURCES: Readonly<ContactActivitySources> = {}

function ContactGroup({
  label,
  contacts,
  phone,
  notUpgraded,
}: {
  label: string
  contacts: DirectoryRow[]
  phone: boolean
  notUpgraded: ReadonlySet<string>
}) {
  const navigate = useNavigate()
  const chevron = phone ? (
    <PhoneIcon name="chevron-right" size={16} color="var(--text-secondary)" />
  ) : (
    <RowChevron />
  )
  return (
    <div className="ww-contacts__section">
      <span className="ww-contacts__label">{label}</span>
      <div className="ww-contacts__group">
        {contacts.map((c) => (
          <ContactRow
            key={c.id}
            tag={shownContactTag(c)}
            name={shownContactName(c)}
            isL1={c.addressKind === "ethereum-l1"}
            colors={avatarColors(shownContactTag(c))}
            avatarStyle={phone ? { fontSize: 28, fontWeight: 500 } : undefined}
            trailing={
              c.addressKind === "aztec-l2" && notUpgraded.has(c.tag.toLowerCase()) ? (
                <span className="ww-contacts__trailing">
                  <StatusBadge label={recipientNotUpgradedCopy.badge} badgeStyle="pending" />
                  {chevron}
                </span>
              ) : (
                chevron
              )
            }
            onClick={() => navigate(`/contacts/${encodeURIComponent(c.id)}`)}
          />
        ))}
      </div>
    </div>
  )
}

/** The phone owns its header and shared search; desktop keeps the shell search, and Add contact
 *  sends the cursor there. */
export function ContactsScreen() {
  const navigate = useNavigate()
  const { contacts } = useContactDirectory()
  const phone = usePhoneLayout()
  const { openScanner, scannerAvailable } = useShellActions()
  const back = useBack(REQUESTS_PATH)
  const session = useSession()
  const all = useStore(session.contactActivity)
  // Only the phone layout lists recent contacts.
  const sources = phone ? all : NO_SOURCES
  const recent = useMemo(() => recentContacts(contacts, sources), [contacts, sources])
  const list = useScreenFlow({}, () =>
    openContactListFlow(contactListFlowDeps(session, contactBook(session))),
  )
  const notUpgraded = useStore(list.state, (s) => s.notUpgraded)

  return (
    <div className="ww-panel ww-contacts">
      <div className="ww-panel__head ww-contacts__head">
        {phone ? (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-contacts__back"
            aria-label={copy.back}
            onClick={back}
          >
            <span className="zkm-glass-circle zkm-glass-circle--faint ww-contacts__back-disc">
              <PhoneIcon name="arrow-left" size={24} color="var(--ink)" />
            </span>
          </button>
        ) : (
          <span className={styles.contactsBackDesk}>
            <TopNavIconButton icon="arrow-left" ariaLabel={copy.back} onClick={back} />
          </span>
        )}
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
        {!phone && (
          <button
            type="button"
            className={`zkm-btn-reset zkm-pressable ${styles.contactsAdd}`}
            onClick={() => navigate("/contacts", { replace: true, state: { searchFocus: true } })}
          >
            <Icon name="user-follow" size={16} color="var(--ink)" />

            {copy.add}
          </button>
        )}
      </div>
      {phone && (
        <div className="ww-contacts__search">
          <TagSearchBar />
          {scannerAvailable && (
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-contacts__search-action"
              aria-label={copy.scan}
              onClick={openScanner}
            >
              <PhoneIcon name="scan" size={20.16} color="var(--ink)" />
            </button>
          )}
        </div>
      )}
      <MessagingBanner />
      {contacts.length === 0 ? (
        <>
          <NonContactRequestsEntry className={styles.contactsRequestsEntry} />
          <div className="ww-empty">
            <img src={emptyArt} alt="" width={88} height={86} />
            <GradientText size={18} weight={700}>
              {copy.emptyTitle}
            </GradientText>
            <span>{copy.emptyBody}</span>
          </div>
        </>
      ) : (
        <div className="ww-panel__scroll">
          <NonContactRequestsEntry />
          {phone && recent.length > 0 && (
            <ContactGroup
              label={copy.recent}
              contacts={recent}
              phone={phone}
              notUpgraded={notUpgraded}
            />
          )}
          <ContactGroup
            label={copy.all}
            contacts={contacts}
            phone={phone}
            notUpgraded={notUpgraded}
          />
        </div>
      )}
    </div>
  )
}
