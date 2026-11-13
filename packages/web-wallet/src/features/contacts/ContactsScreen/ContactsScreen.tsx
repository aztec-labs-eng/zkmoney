import { useMemo } from "react"
import { useNavigate } from "react-router-dom"
import {
  recentContacts,
  type ContactActivitySources,
  type ContactRow as DirectoryRow,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useContactDirectory } from "../../../session/contacts"
import {
  GradientInitialAvatar,
  GradientText,
  MenuList,
  MenuListRow,
  PageHeader,
  PillButton,
  SectionHeader,
  StatusBadge,
  avatarColors,
  contactRowLabels,
} from "@obsidion/web-ds"
import { PhoneIcon } from "../../../ui/PhoneIcon"
import { useShellActions } from "../../../ui/AppShell/AppShell"
import { usePhoneLayout } from "../../../ui/usePhoneLayout"
import { useBack } from "../../../ui/hooks"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { TagSearchBar } from "../TagSearchBar"
import { useNotUpgradedTags } from "@obsidion/wallet-features/flows/contacts/useNotUpgradedTags"
import { useSession } from "../../../session/session"
import emptyArt from "../../../assets/contacts/empty-contacts.webp"
import { MessagingBanner } from "../../../platform/xmtp/MessagingBanner"
import { NonContactRequestsCard } from "../../requests/NonContactRequestsScreen"
import styles from "./ContactsScreen.module.css"
import copy from "@obsidion/wallet-features/contacts/ContactsScreen/ContactsScreen.copy"

const NO_SOURCES: Readonly<ContactActivitySources> = {}

function ContactList({
  label,
  contacts,
  notUpgraded,
}: {
  label: string
  contacts: DirectoryRow[]
  notUpgraded: ReadonlySet<string>
}) {
  const navigate = useNavigate()
  return (
    <MenuList ariaLabel={label}>
      {contacts.map((c) => {
        const { title, subtitle, initialSource } = contactRowLabels({
          tag: c.tag,
          name: c.name,
          isL1: c.addressKind === "ethereum-l1",
        })
        return (
          <MenuListRow
            key={c.id}
            leading={
              <GradientInitialAvatar name={initialSource} colors={avatarColors(c.tag)} size={40} />
            }
            title={title}
            subtitle={subtitle}
            value={
              notUpgraded.has(c.tag.toLowerCase()) ? (
                <StatusBadge label={recipientNotUpgradedCopy.badge} badgeStyle="pending" />
              ) : undefined
            }
            onClick={() => navigate(`/contacts/${encodeURIComponent(c.id)}`)}
          />
        )
      })}
    </MenuList>
  )
}

/** Every contact in one list. The phone owns its header and shared search; desktop keeps the
 *  shell search, and Add contact sends the cursor there. */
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
  const notUpgraded = useNotUpgradedTags(
    session,
    useMemo(
      () => contacts.filter((c) => c.addressKind === "aztec-l2").map((c) => c.tag),
      [contacts],
    ),
  )
  const addContact = () => navigate("/contacts", { replace: true, state: { searchFocus: true } })

  return (
    <div
      className={phone ? "ww-panel ww-contacts" : `ww-contacts ${styles.page}`}
      data-testid="contacts"
    >
      {phone ? (
        <>
          <div className="ww-panel__head ww-contacts__head">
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
            <GradientText size={24} weight={700}>
              {copy.title}
            </GradientText>
          </div>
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
        </>
      ) : (
        <PageHeader
          title={copy.title}
          trailing={
            <PillButton
              label={copy.add}
              trailingIcon="add-large-line"
              size="md"
              onClick={addContact}
            />
          }
        />
      )}
      <MessagingBanner />
      <div className={styles.body}>
        <NonContactRequestsCard />
        {phone && recent.length > 0 && (
          <section className={styles.section}>
            <SectionHeader title={copy.recent} tone="muted" />
            <ContactList label={copy.recent} contacts={recent} notUpgraded={notUpgraded} />
          </section>
        )}
        {contacts.length > 0 && (
          <section className={styles.section}>
            <SectionHeader title={copy.all} tone="muted" />
            <ContactList label={copy.all} contacts={contacts} notUpgraded={notUpgraded} />
          </section>
        )}
        {contacts.length === 0 && (
          <div className="ww-empty">
            <img src={emptyArt} alt="" width={88} height={86} />
            <GradientText size={18} weight={700}>
              {copy.emptyTitle}
            </GradientText>
            <span>{copy.emptyBody}</span>
          </div>
        )}
      </div>
    </div>
  )
}
