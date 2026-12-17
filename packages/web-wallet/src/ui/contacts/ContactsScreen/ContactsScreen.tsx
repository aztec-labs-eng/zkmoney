import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import type { Address } from "viem"
import { useContactDirectory } from "../../../session/contacts"
import {
  EmptyState,
  FilterChips,
  PageHeader,
  PillButton,
  Section,
  SectionHeader,
} from "@obsidion/web-ds"
import { MessagingBanner } from "../MessagingBanner/MessagingBanner"
import { NonContactRequestsCard } from "../../requests/NonContactRequestsScreen"
import { filterByKind, type ContactFilter } from "../contactKinds"
import { ContactList, useContactListFacts } from "../ContactList/ContactList"
import { RecipientSearch } from "../RecipientSearch/RecipientSearch"
import { AddContactSheet } from "../AddContactSheet/AddContactSheet"
import { useActivationFirst } from "../../shell/useActivationFirst"
import styles from "./ContactsScreen.module.css"
import copy from "@obsidion/wallet-features/contacts/ContactsScreen/ContactsScreen.copy"
import { listedContacts } from "@obsidion/wallet-features/contacts/contactsView"

/** Every contact the user added or paid, filtered by kind, each with its privacy rating where every answer is known, under
 *  the recipient search. Add contact opens the add-contact sheet, or the deposit before the account
 *  is activated; a pasted address opens it on that address. */
export function ContactsScreen() {
  const navigate = useNavigate()
  const [adding, setAdding] = useState<{ address?: Address }>()
  const activationFirst = useActivationFirst()
  const directory = useContactDirectory().contacts
  const contacts = useMemo(() => listedContacts(directory), [directory])
  const [filter, setFilter] = useState<ContactFilter>("all")
  const [query, setQuery] = useState("")
  const { rated, notUpgraded } = useContactListFacts()
  const shown = useMemo(() => filterByKind(contacts, filter), [contacts, filter])
  const open = (id: string) => navigate(`/contacts/${encodeURIComponent(id)}`)

  return (
    <div className={`ww-contacts ${styles.page}`} data-testid="contacts">
      <PageHeader
        title={copy.title}
        trailing={
          <span className={styles.actions}>
            <PillButton
              label={copy.add}
              trailingIcon="plus"
              size="md"
              onClick={() => activationFirst(() => setAdding({}))}
            />
          </span>
        }
      />
      <RecipientSearch
        query={query}
        onQuery={setQuery}
        rated={rated}
        onContact={(c) => open(c.id)}
        onTag={open}
        onAddress={(address) => activationFirst(() => setAdding({ address }))}
      />
      {!query.trim() && (
        <>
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
        </>
      )}
      {adding && (
        <AddContactSheet initialAddress={adding.address} onClose={() => setAdding(undefined)} />
      )}
    </div>
  )
}
