import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { normalizeTag } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useContactDirectory } from "../../../session/contacts"
import {
  ContactRow,
  EmptyState,
  GradientSpinner,
  IconCircle,
  ListRow,
  TextField,
  avatarColors,
} from "@obsidion/web-ds"
import {
  filterContacts,
  shouldResolveInline,
} from "@obsidion/wallet-features/contacts/contactsView"
import { useInlineContactSearch } from "@obsidion/wallet-features/flows/contacts/useInlineContactSearch"
import {
  contactSearchFlowDeps,
  openContactSearchFlow,
} from "@obsidion/wallet-features/flows/contacts/contactSearchFlow"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import tagCopy from "@obsidion/wallet-features/contacts/TagSearchBar.copy"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { l2ContactLabel } from "@obsidion/wallet-features/contactName"
import { recentPeople } from "@obsidion/wallet-features/contacts/recentPeople"
import { useSession } from "../../../session/session"
import styles from "./RequestContactPicker.module.css"
import { fmt } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/receive/RequestContactPicker/RequestContactPicker.copy"
import searchCopy from "@obsidion/wallet-features/contacts/RecipientSearch/RecipientSearch.copy"

const RECENT_COUNT = 4

/** Requests from a contact: recent zk.money people, a search over contacts, or a typed @tag, each with its own Request. */
export function RequestContactPicker({
  sending,
  dimmed,
  onRequest,
}: {
  /** The tag whose request is on its way. */
  sending?: string
  /** No amount yet: Request looks off, and a tap still reaches onRequest so the amount can ask for one. */
  dimmed?: boolean
  onRequest: (tag: string) => void
}) {
  const navigate = useNavigate()
  const { contacts } = useContactDirectory()
  const sources = useStore(useSession().contactActivity)
  const [query, setQuery] = useState("")
  const ownTag = useStore(useSession().identity, (s) => s.value?.handle)

  // Requests travel over messaging, so only zk.money tags can get one.
  const people = useMemo(
    () =>
      (query.trim()
        ? filterContacts(contacts, query)
        : recentPeople(contacts, sources, RECENT_COUNT)
      ).filter((c) => c.addressKind === "aztec-l2"),
    [contacts, sources, query],
  )
  // A typed @tag no contact holds is looked up as the side navigation's search does: only one the
  // registry holds gets a Request.
  const session = useSession()
  const search = useScreenFlow({ query }, (latest) =>
    openContactSearchFlow(contactSearchFlowDeps(session), latest),
  )
  const panel = useInlineContactSearch(session, search, contacts, query).panel
  const typed = normalizeTag(query)
  const fresh = !!typed && typed !== ownTag && !people.some((c) => normalizeTag(c.tag) === typed)
  const waiting = fresh && panel.kind === "none" && shouldResolveInline(contacts, query, ownTag)
  const lookingUp = fresh && (panel.kind === "looking-up" || waiting)
  const offered = fresh && panel.kind === "add-offer" ? panel.tag : undefined
  const miss = !fresh
    ? undefined
    : panel.kind === "not-upgraded"
    ? {
        title: recipientNotUpgradedCopy.title(panel.tag),
        line: recipientNotUpgradedCopy.searchSubtitle,
      }
    : panel.kind === "reserved"
    ? { title: fmt(tagCopy.reserved, { tag: panel.tag }), line: tagCopy.reservedHint }
    : panel.kind === "no-user-found"
    ? { title: fmt(tagCopy.notRegistered, { tag: panel.tag }), line: tagCopy.notRegisteredHint }
    : undefined

  const row = (tag: string, name?: string, key = tag) => {
    const target = normalizeTag(tag) ?? tag
    return (
      <ContactRow
        key={key}
        tag={tag}
        name={name}
        colors={avatarColors(tag)}
        onOpen={() => navigate(`/contacts/${encodeURIComponent(target)}`)}
        openLabel={fmt(copy.openChat, {
          name: (name !== undefined && l2ContactLabel({ name, tag })) || `@${target}`,
        })}
        trailing={
          <button
            type="button"
            className={`zkm-btn-reset zkm-hover zkm-pressable zkm-gradient-button ${styles.requestPickAsk}`}
            data-dimmed={dimmed || undefined}
            onClick={() => !sending && onRequest(target)}
          >
            {sending === target ? copy.sending : copy.request}
          </button>
        }
      />
    )
  }

  return (
    <div className="ww-request-pick">
      <TextField
        value={query}
        onChange={setQuery}
        placeholder={copy.search}
        onClear={() => setQuery("")}
        clearLabel={searchCopy.clear}
      />
      {!query.trim() && people.length > 0 && (
        <span className="ww-contacts__label">{copy.recent}</span>
      )}
      {(people.length > 0 || lookingUp || offered || miss) && (
        <div className="ww-contacts__group">
          {people.map((c) => row(c.tag, c.name, c.id))}
          {lookingUp ? (
            <ListRow
              className={styles.status}
              title={tagCopy.lookingUp}
              subtitle={`@${typed}`}
              leading={<GradientSpinner size={40} />}
            />
          ) : offered ? (
            row(offered)
          ) : (
            miss && (
              <ListRow
                className={styles.status}
                title={miss.title}
                subtitle={miss.line}
                leading={<IconCircle name="user-unfollow" glyphSize={24} />}
              />
            )
          )}
        </div>
      )}
      {!query.trim() && people.length === 0 && <EmptyState body={copy.empty} />}
    </div>
  )
}
