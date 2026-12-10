import { useId, useRef, useState, type InputHTMLAttributes } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { normalizeTag } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { WalletError } from "@obsidion/core/errors"
import { useContactDirectory } from "../../session/contacts"
import { useSession } from "../../session/session"
import {
  ClearButton,
  ContactRow,
  GradientSpinner,
  Icon,
  IconCircle,
  ListRow,
  RowChevron,
  SearchField,
  avatarColors,
} from "@obsidion/web-ds"
import { PhoneIcon } from "../parts/PhoneIcon"
import { usePhoneLayout } from "../parts/usePhoneLayout"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import {
  filterContacts,
  shouldResolveInline,
  shownContactName,
  shownContactTag,
} from "@obsidion/wallet-features/contacts/contactsView"
import { useInlineContactSearch } from "@obsidion/wallet-features/flows/contacts/useInlineContactSearch"
import {
  contactSearchFlowDeps,
  openContactSearchFlow,
} from "@obsidion/wallet-features/flows/contacts/contactSearchFlow"
import { useDomEffect } from "../parts/useDomEffect"
import { useMenuKeys } from "../parts/useMenuKeys"
import { useScreenFlow } from "../parts/useScreenFlow"
import { fmt } from "../../lib/fmt"
import { errorMessage } from "../../errors/catalog"
import copy from "@obsidion/wallet-features/contacts/TagSearchBar.copy"
import searchCopy from "@obsidion/wallet-features/contacts/RecipientSearch/RecipientSearch.copy"

/**
 * Top-bar @tag search: the Contacts search (local filter + inline registry resolution) in a pill
 * with a dropdown of results. Picking a row opens the person; an unsaved tag opens unsaved, and its
 * page carries Add contact.
 */
export function TagSearchBar({
  autoFocus = false,
  onDismiss,
  initialQuery = "",
  placeholder = copy.search,
  field = false,
}: {
  autoFocus?: boolean
  onDismiss?: () => void
  initialQuery?: string
  placeholder?: string
  /** The design system's search field with no suffix: the side navigation's, and the phone top bar's. */
  field?: boolean
} = {}) {
  const phone = usePhoneLayout()
  const navigate = useNavigate()
  const location = useLocation()
  const input = useRef<HTMLInputElement>(null)
  const { contacts } = useContactDirectory()
  const [query, setQuery] = useState(initialQuery)
  const [focused, setFocused] = useState(false)
  const resultId = useId()
  const root = useRef<HTMLDivElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const session = useSession()
  const search = useScreenFlow({ query }, (latest) =>
    openContactSearchFlow(contactSearchFlowDeps(session), latest),
  )
  const inline = useInlineContactSearch(session, search, contacts, query)

  const dismiss = () => {
    inline.cancel()
    setFocused(false)
  }
  const dismissRef = useRef(dismiss)
  dismissRef.current = dismiss

  useDomEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) dismissRef.current()
    }
    document.addEventListener("pointerdown", onDown)
    return () => document.removeEventListener("pointerdown", onDown)
  }, [])

  // The scanner's tag, or Contacts' Add button asking for the field, rides on the route.
  const state = location.state as Record<string, unknown> | null
  const seeded =
    location.pathname === "/contacts" &&
    (typeof state?.searchTag === "string" || state?.searchFocus === true)
  const takeSeed = (seed: string | undefined) => {
    // Contacts' Add button: an empty field, ready to type into.
    if (seed === undefined) {
      setFocused(true)
      input.current?.focus()
      return
    }
    const tag = normalizeTag(seed)
    if (!tag) return
    dismiss()
    setQuery(tag)
    setFocused(true)
    input.current?.focus()
  }

  const go = (id: string) => {
    setQuery("")
    setFocused(false)
    input.current?.blur()
    navigate(`/contacts/${encodeURIComponent(id)}`)
  }

  const filtered = query.trim() ? filterContacts(contacts, query) : []
  const panel = inline.panel
  const ownTag = useStore(session.identity, (s) => s.value?.handle)
  // As Send's search: nothing else answers a typed @tag when it is the user's own, one the
  // registry can't hold, or one whose lookup waits out its delay.
  const unanswered = !!query.trim() && filtered.length === 0 && panel.kind === "none"
  const typedTag = normalizeTag(query)
  const own = unanswered && !!ownTag && !!typedTag && typedTag === normalizeTag(ownTag)
  const waiting = unanswered && !own && shouldResolveInline(contacts, query, ownTag)
  const open = focused && (filtered.length > 0 || panel.kind !== "none" || unanswered)

  const keys = useMenuKeys(results, { value: query, onClear: () => setQuery("") })

  const inputProps = {
    "type": "search",
    "aria-label": copy.search,
    "aria-controls": open ? resultId : undefined,
    autoFocus,
    placeholder,
    "inputMode": "search",
    "autoComplete": "off",
    "autoCorrect": "off",
    "autoCapitalize": "none",
    "spellCheck": false,
    "value": query,
    "onChange": (e) => {
      setQuery(e.target.value)
      setFocused(true)
    },
    "onFocus": () => setFocused(true),
    "onKeyDown": (e) => {
      if (e.key === "Escape" && !query) {
        e.stopPropagation()
        dismiss()
        onDismiss?.()
        return
      }
      keys(e)
    },
  } satisfies InputHTMLAttributes<HTMLInputElement>

  const clearButton = query ? (
    <ClearButton
      label={searchCopy.clear}
      size={14}
      onClick={() => {
        setQuery("")
        input.current?.focus()
      }}
    />
  ) : undefined

  return (
    <div
      className={field ? "ww-search-field" : "ww-search"}
      ref={root}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node))
          dismiss()
      }}
    >
      {field ? (
        <SearchField ref={input} {...inputProps} trailing={clearButton} />
      ) : (
        <>
          {phone ? (
            <PhoneIcon name="search-field" size={18} color="var(--text-primary)" />
          ) : (
            <Icon name="search" size={18} />
          )}
          <input ref={input} {...inputProps} />
          <span className="ww-search__suffix">{copy.suffix}</span>
          {clearButton}
        </>
      )}
      {open && (
        <div
          ref={results}
          className="zkm-menu-surface ww-search__results"
          id={resultId}
          role="region"
          aria-label={copy.results}
          // The field keeps focus through a press on a result. On a phone, losing it would drop the
          // keyboard mid-tap, and the page that moves under the finger loses the click.
          onMouseDown={(e) => e.preventDefault()}
        >
          {filtered.map((c) => (
            <ContactRow
              key={c.id}
              className="ww-search__row"
              tag={shownContactTag(c)}
              name={shownContactName(c)}
              isL1={c.addressKind === "ethereum-l1"}
              colors={avatarColors(shownContactTag(c))}
              trailing={
                phone ? (
                  <PhoneIcon name="chevron-right" size={16} color="var(--text-secondary)" />
                ) : undefined
              }
              onClick={() => go(c.id)}
            />
          ))}
          {own && (
            <ListRow
              className="ww-search__row ww-search__row--static"
              title={searchCopy.own}
              subtitle={searchCopy.ownHint}
              leading={<IconCircle name="person" glyphSize={24} />}
            />
          )}
          {unanswered && !own && !waiting && (
            <ListRow
              className="ww-search__row ww-search__row--static"
              title={copy.notFound}
              subtitle={copy.notFoundHint}
              leading={<IconCircle name="user-unfollow" glyphSize={24} />}
            />
          )}
          {(panel.kind === "looking-up" || waiting) && (
            <div className="ww-search__row ww-search__row--static">
              <span className="ww-search__spinner">
                <GradientSpinner size={30} />
              </span>
              <span className="ww-search__status">{copy.lookingUp}</span>
            </div>
          )}
          {panel.kind === "add-offer" && (
            <button
              type="button"
              className="zkm-btn-reset ww-search__row"
              aria-label={fmt(copy.open, { tag: panel.tag })}
              onClick={() => go(panel.tag)}
            >
              <ListRow
                title={`@${panel.tag}`}
                subtitle={copy.zkMoney}
                leading={<IconCircle name="user-follow" glyphSize={24} />}
                trailing={
                  <span className="ww-search__trailing">
                    {copy.notContact}
                    {phone ? (
                      <PhoneIcon name="chevron-right" size={16} color="var(--text-secondary)" />
                    ) : (
                      <RowChevron />
                    )}
                  </span>
                }
              />
            </button>
          )}
          {panel.kind === "no-user-found" && (
            <ListRow
              className="ww-search__row ww-search__row--static"
              title={copy.notFound}
              subtitle={copy.notFoundHint}
              leading={<IconCircle name="user-unfollow" glyphSize={24} />}
            />
          )}
          {panel.kind === "failed" && (
            <div className="ww-search__row ww-search__row--static">
              <IconCircle name="user-unfollow" glyphSize={24} />
              <span className="ww-search__status">{errorMessage(new WalletError(panel.code))}</span>
            </div>
          )}
          {panel.kind === "reserved" && (
            <ListRow
              className="ww-search__row ww-search__row--static"
              title={fmt(copy.reserved, { tag: panel.tag })}
              subtitle={copy.reservedHint}
              leading={<IconCircle name="user-unfollow" glyphSize={24} />}
            />
          )}
          {panel.kind === "not-upgraded" && (
            <button
              type="button"
              className="zkm-btn-reset ww-search__row"
              aria-label={fmt(copy.open, { tag: panel.tag })}
              onClick={() => go(panel.tag)}
            >
              <ListRow
                title={recipientNotUpgradedCopy.title(panel.tag)}
                subtitle={recipientNotUpgradedCopy.searchSubtitle}
                leading={<IconCircle name="user-unfollow" glyphSize={24} />}
                trailing={
                  phone ? (
                    <PhoneIcon name="chevron-right" size={16} color="var(--text-secondary)" />
                  ) : (
                    <RowChevron />
                  )
                }
              />
            </button>
          )}
          {location.pathname !== "/contacts" && (
            <button
              type="button"
              className="zkm-btn-reset ww-search__row ww-search__row--pinned"
              onClick={() => {
                setQuery("")
                setFocused(false)
                input.current?.blur()
                navigate("/contacts")
              }}
            >
              <ListRow
                title={copy.seeAll}
                subtitle={copy.seeAllHint}
                leading={<IconCircle name="person" glyphSize={24} />}
                trailing={
                  phone ? (
                    <PhoneIcon name="chevron-right" size={16} color="var(--text-secondary)" />
                  ) : (
                    <RowChevron />
                  )
                }
              />
            </button>
          )}
        </div>
      )}
      {seeded && <RouteSeed key={location.key} take={takeSeed} />}
    </div>
  )
}

/** Takes the search seed the route carries once per location, and drops it from the route. */
function RouteSeed({ take }: { take: (seed: string | undefined) => void }) {
  const location = useLocation()
  const navigate = useNavigate()
  useScreenFlow({ location, navigate, take }, (live) => {
    let taken = false
    return {
      start() {
        if (taken) return
        taken = true
        const { location, navigate, take } = live()
        const rest = { ...(location.state as Record<string, unknown>) }
        const seed = typeof rest.searchTag === "string" ? rest.searchTag : undefined
        delete rest.searchTag
        delete rest.searchFocus
        navigate(
          { pathname: location.pathname, search: location.search, hash: location.hash },
          { replace: true, state: Object.keys(rest).length ? rest : null },
        )
        take(seed)
      },
    }
  })
  return null
}
