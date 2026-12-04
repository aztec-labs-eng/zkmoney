import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import type { ContactRow as DirectoryRow } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { contactBook, useContactDirectory } from "../../../session/contacts"
import {
  EmptyState,
  FilterChips,
  MenuList,
  MenuListRow,
  PageHeader,
  PillButton,
  PrivacyRating,
  Section,
  SectionHeader,
  StatusBadge,
  contactRowLabels,
} from "@obsidion/web-ds"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import badgeCopy from "@obsidion/wallet-features/PrivacyBadge.copy"
import { useWalletPrivacy } from "@obsidion/wallet-features/flows/useWalletPrivacy"
import type { WalletPrivacy } from "@obsidion/wallet-features/walletPrivacy"
import { useSavedL1Wallets } from "../../../session/savedL1Wallets"
import { shownContactName, shownContactTag } from "@obsidion/wallet-features/contacts/contactsView"
import {
  contactListFlowDeps,
  openContactListFlow,
} from "@obsidion/wallet-features/flows/contacts/contactListFlow"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { useSession } from "../../../session/session"
import { MessagingBanner } from "../MessagingBanner/MessagingBanner"
import { NonContactRequestsCard } from "../../requests/NonContactRequestsScreen"
import { contactRating, filterByKind, type ContactFilter } from "../contactKinds"
import { ContactKindAvatar } from "../ContactKindAvatar/ContactKindAvatar"
import { PrivacyRatedModal } from "../../parts/PrivacyBadge/PrivacyBadge"
import { AddContactSheet } from "../AddContactSheet/AddContactSheet"
import { useActivationFirst } from "../../shell/useActivationFirst"
import styles from "./ContactsScreen.module.css"
import copy from "@obsidion/wallet-features/contacts/ContactsScreen/ContactsScreen.copy"

/** Every saved Ethereum address, so each row can be rated. */
const ALL_WALLETS = Number.POSITIVE_INFINITY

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
  // The explainer a row's rating opened, with a friend's note for a zk.money friend.
  const [explained, setExplained] = useState<"friend" | "wallet">()
  return (
    <>
      <MenuList ariaLabel={label}>
        {contacts.map((c) => {
          const { title, subtitle, initialSource } = contactRowLabels({
            tag: shownContactTag(c),
            name: shownContactName(c),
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
                ) : undefined
              }
              action={
                !stale && rating ? (
                  <PrivacyRating
                    tones={[rating.ring.linked, rating.ring.activity, rating.ring.identity]}
                    label={badgeCopy.meter[rating.level]}
                    onClick={() => setExplained(c.addressKind === "aztec-l2" ? "friend" : "wallet")}
                  />
                ) : undefined
              }
              onClick={() => navigate(`/contacts/${encodeURIComponent(c.id)}`)}
            />
          )
        })}
      </MenuList>
      {explained && (
        <PrivacyRatedModal
          {...(explained === "friend" && { note: badgeCopy.friendNote })}
          onClose={() => setExplained(undefined)}
        />
      )}
    </>
  )
}

/** Every contact, filtered by kind, each with its privacy rating where every answer is known. Add
 *  contact opens the add-contact sheet, or the deposit before the account is activated. */
export function ContactsScreen() {
  const [adding, setAdding] = useState(false)
  const activationFirst = useActivationFirst()
  const { contacts } = useContactDirectory()
  const session = useSession()
  const [filter, setFilter] = useState<ContactFilter>("all")
  const rated = useWalletPrivacy(session, useSavedL1Wallets(ALL_WALLETS))
  const list = useScreenFlow({}, () =>
    openContactListFlow(contactListFlowDeps(session, contactBook(session))),
  )
  const notUpgraded = useStore(list.state, (s) => s.notUpgraded)
  const shown = useMemo(() => filterByKind(contacts, filter), [contacts, filter])

  return (
    <div className={`ww-contacts ${styles.page}`} data-testid="contacts">
      <PageHeader
        title={copy.title}
        trailing={
          <span className={styles.actions}>
            <PillButton
              label={copy.add}
              trailingIcon="add-large-line"
              size="md"
              onClick={() => activationFirst(() => setAdding(true))}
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
            <Section>
              <SectionHeader title={copy.sections[filter]} tone="muted" />
              {shown.length > 0 ? (
                <ContactList
                  label={copy.sections[filter]}
                  contacts={shown}
                  notUpgraded={notUpgraded}
                  rated={rated}
                />
              ) : (
                <EmptyState body={copy.none[filter]} />
              )}
            </Section>
          </>
        ) : (
          <EmptyState icon="contacts-book-line" title={copy.emptyTitle} body={copy.emptyBody} />
        )}
      </div>
      {adding && <AddContactSheet onClose={() => setAdding(false)} />}
    </div>
  )
}
