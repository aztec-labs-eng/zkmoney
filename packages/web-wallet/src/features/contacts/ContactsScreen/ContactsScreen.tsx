import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import type { ContactRow as DirectoryRow } from "@obsidion/front-core"
import { useContactDirectory } from "../../../session/contacts"
import {
  ContactAvatar,
  FilterChips,
  GradientText,
  MenuList,
  MenuListRow,
  PageHeader,
  PillButton,
  PrivacyRating,
  SectionHeader,
  StatusBadge,
  TopNavIconButton,
  contactRowLabels,
} from "@obsidion/web-ds"
import { useShellActions } from "../../../ui/AppShell/AppShell"
import { usePhoneLayout } from "../../../ui/usePhoneLayout"
import { recipientNotUpgradedCopy } from "../../migration/upgradeCopy"
import privacyCopy from "../../withdraw/PrivacyBadge/PrivacyBadge.copy"
import { useWalletPrivacy, type WalletPrivacy } from "../../withdraw/useWalletPrivacy"
import { useSavedL1Wallets } from "../../../session/savedL1Wallets"
import { useNotUpgradedTags } from "../useNotUpgradedTags"
import emptyArt from "../../../assets/contacts/empty-contacts.webp"
import etherfiLogo from "../../../assets/apps/etherfi.webp"
import { MessagingBanner } from "../../../platform/xmtp/MessagingBanner"
import { NonContactRequestsCard } from "../../requests/NonContactRequestsScreen"
import { contactKindOf, contactRating, filterByKind, type ContactFilter } from "../contactKinds"
import styles from "./ContactsScreen.module.css"
import copy from "./ContactsScreen.copy"

/** Every saved Ethereum address, so each row can be rated. */
const ALL_WALLETS = Number.POSITIVE_INFINITY

/** A contact's avatar by its kind: an app shows its logo. */
export function ContactKindAvatar({
  contact,
  name,
  size,
}: {
  contact: Pick<DirectoryRow, "addressKind" | "provider">
  name: string
  size?: number
}) {
  const kind = contactKindOf(contact)
  if (kind === "app") return <ContactAvatar kind="logo" name={name} src={etherfiLogo} size={size} />
  return <ContactAvatar kind={kind} name={name} size={size} />
}

function ContactList({
  label,
  contacts,
  notUpgraded,
  rated,
}: {
  label: string
  contacts: DirectoryRow[]
  notUpgraded: ReadonlySet<string>
  rated: ReadonlyMap<string, WalletPrivacy>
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
        const rating = contactRating(c, rated)
        const stale = c.addressKind === "aztec-l2" && notUpgraded.has(c.tag.toLowerCase())
        return (
          <MenuListRow
            key={c.id}
            leading={<ContactKindAvatar contact={c} name={initialSource} />}
            title={title}
            subtitle={subtitle}
            value={
              stale ? (
                <StatusBadge label={recipientNotUpgradedCopy.badge} badgeStyle="pending" />
              ) : (
                rating && (
                  <PrivacyRating
                    tones={[rating.ring.linked, rating.ring.activity, rating.ring.identity]}
                    label={privacyCopy.level[rating.level]}
                  />
                )
              )
            }
            onClick={() => navigate(`/contacts/${encodeURIComponent(c.id)}`)}
          />
        )
      })}
    </MenuList>
  )
}

/** Every contact, filtered by kind, each with its privacy rating where every answer is known. Add
 *  contact sends the cursor to the shell's search. */
export function ContactsScreen() {
  const navigate = useNavigate()
  const { contacts } = useContactDirectory()
  const phone = usePhoneLayout()
  const { openScanner, scannerAvailable } = useShellActions()
  const [filter, setFilter] = useState<ContactFilter>("all")
  const rated = useWalletPrivacy(useSavedL1Wallets(ALL_WALLETS))
  const notUpgraded = useNotUpgradedTags(
    useMemo(
      () => contacts.filter((c) => c.addressKind === "aztec-l2").map((c) => c.tag),
      [contacts],
    ),
  )
  const shown = useMemo(() => filterByKind(contacts, filter), [contacts, filter])
  const addContact = () => navigate("/contacts", { replace: true, state: { searchFocus: true } })

  return (
    <div className={`ww-contacts ${styles.page}`} data-testid="contacts">
      <PageHeader
        title={copy.title}
        trailing={
          <span className={styles.actions}>
            {phone && scannerAvailable && (
              <TopNavIconButton
                variant="outline"
                icon="qr-code-line"
                ariaLabel={copy.scan}
                onClick={() => openScanner()}
              />
            )}
            <PillButton
              label={copy.add}
              trailingIcon="add-large-line"
              size="md"
              onClick={addContact}
            />
          </span>
        }
      />
      <MessagingBanner />
      <div className={styles.body}>
        <NonContactRequestsCard />
        {contacts.length > 0 ? (
          <>
            <FilterChips
              ariaLabel={copy.filterLabel}
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: copy.filters.all },
                { value: "friends", label: copy.filters.friends },
                { value: "wallets", label: copy.filters.wallets },
              ]}
            />
            <section className={styles.section}>
              <SectionHeader title={copy.sections[filter]} tone="muted" />
              {shown.length > 0 ? (
                <ContactList
                  label={copy.sections[filter]}
                  contacts={shown}
                  notUpgraded={notUpgraded}
                  rated={rated}
                />
              ) : (
                <p className={styles.none}>{copy.none[filter]}</p>
              )}
            </section>
          </>
        ) : (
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
