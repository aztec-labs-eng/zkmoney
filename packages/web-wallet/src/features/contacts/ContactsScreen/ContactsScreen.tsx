import { useMemo, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import {
  recentContacts,
  useStore,
  type ContactActivitySources,
  type ContactRow as DirectoryRow,
} from "@obsidion/front-core"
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
import { recipientNotUpgradedCopy } from "../../migration/upgradeCopy"
import { REQUESTS_PATH } from "../../requests/nonContactView"
import { TagSearchBar } from "../TagSearchBar"
import { useNotUpgradedTags } from "../useNotUpgradedTags"
import { useSession } from "../../../session/session"
import emptyArt from "../../../assets/contacts/empty-contacts.webp"
import { MessagingBanner } from "../../../platform/xmtp/MessagingBanner"
import { NonContactRequestsCard } from "../../requests/NonContactRequestsScreen"
import styles from "./ContactsScreen.module.css"
import copy from "./ContactsScreen.copy"

const NO_SOURCES: ContactActivitySources = {}
/** A section lists this many before "View all" shows the rest. */
const PREVIEW = 5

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

/** A section of contacts that shows the first few until "View all" opens the rest in place. */
function ContactSection({
  label,
  contacts,
  notUpgraded,
  children,
}: {
  label: string
  contacts: DirectoryRow[]
  notUpgraded: ReadonlySet<string>
  children?: ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  const long = contacts.length > PREVIEW
  return (
    <section className={styles.section}>
      <SectionHeader
        title={label}
        tone="muted"
        action={
          long
            ? {
                label: expanded ? copy.showLess : copy.viewAll,
                onClick: () => setExpanded(!expanded),
              }
            : undefined
        }
      />
      {children}
      {contacts.length > 0 && (
        <ContactList
          label={label}
          contacts={expanded ? contacts : contacts.slice(0, PREVIEW)}
          notUpgraded={notUpgraded}
        />
      )}
    </section>
  )
}

/** zk.money friends over wallet addresses. The phone owns its header and shared search; desktop
 *  keeps the shell search, and Add contact sends the cursor there. */
export function ContactsScreen() {
  const navigate = useNavigate()
  const { contacts } = useContactDirectory()
  const phone = usePhoneLayout()
  const { openScanner, scannerAvailable } = useShellActions()
  const back = useBack(REQUESTS_PATH)
  const all = useStore(useSession().contactActivity)
  // Only the phone layout lists recent contacts.
  const sources = phone ? all : NO_SOURCES
  const recent = useMemo(() => recentContacts(contacts, sources), [contacts, sources])
  const friends = useMemo(() => contacts.filter((c) => c.addressKind !== "ethereum-l1"), [contacts])
  const wallets = useMemo(() => contacts.filter((c) => c.addressKind === "ethereum-l1"), [contacts])
  const notUpgraded = useNotUpgradedTags(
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
        <ContactSection label={copy.friends} contacts={friends} notUpgraded={notUpgraded}>
          <MenuList ariaLabel={copy.addFriend}>
            <MenuListRow
              icon="at"
              title={copy.addFriend}
              subtitle={copy.addFriendBody}
              onClick={addContact}
            />
          </MenuList>
        </ContactSection>
        {wallets.length > 0 && (
          <ContactSection label={copy.wallets} contacts={wallets} notUpgraded={notUpgraded} />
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
