import { useEffect, useId, useRef, useState, type InputHTMLAttributes } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { normalizeTag } from "@obsidion/front-core"
import { useContactDirectory } from "../../session/contacts"
import { useSession } from "../../session/session"
import {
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
  shownContactName,
  shownContactTag,
} from "@obsidion/wallet-features/contacts/contactsView"
import { useInlineContactSearch } from "@obsidion/wallet-features/flows/contacts/useInlineContactSearch"

/**
 * Top-bar @tag search: the Contacts search (local filter + inline registry resolution) in a pill
 * with a dropdown of results. Picking a row opens the person; an unsaved tag opens unsaved, and its
 * page carries Add contact.
 */
export function TagSearchBar({
  autoFocus = false,
  onDismiss,
  initialQuery = "",
  placeholder = "Search @tag",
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
  const consumed = useRef<string | undefined>(undefined)
  const { contacts } = useContactDirectory()
  const [query, setQuery] = useState(initialQuery)
  const [focused, setFocused] = useState(false)
  const resultId = useId()
  const root = useRef<HTMLDivElement>(null)
  const inline = useInlineContactSearch(useSession(), contacts, query)

  const dismiss = () => {
    inline.cancel()
    setFocused(false)
  }
  const dismissRef = useRef(dismiss)
  dismissRef.current = dismiss

  // eslint-disable-next-line local/effect-hook -- ZKM-1943
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) dismissRef.current()
    }
    document.addEventListener("pointerdown", onDown)
    return () => document.removeEventListener("pointerdown", onDown)
  }, [])

  // eslint-disable-next-line local/effect-hook -- ZKM-1943
  useEffect(() => {
    const state = location.state as Record<string, unknown> | null
    const seed = typeof state?.searchTag === "string" ? state.searchTag : undefined
    if (
      location.pathname !== "/contacts" ||
      (seed === undefined && state?.searchFocus !== true) ||
      consumed.current === location.key
    )
      return
    consumed.current = location.key
    const rest = { ...state }
    delete rest.searchTag
    delete rest.searchFocus
    navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: Object.keys(rest).length ? rest : null },
    )
    // Contacts' Add button: an empty field, ready to type into.
    if (seed === undefined) {
      setFocused(true)
      input.current?.focus()
      return
    }
    const tag = normalizeTag(seed)
    if (!tag) return
    dismissRef.current()
    setQuery(tag)
    setFocused(true)
    input.current?.focus()
  }, [location, navigate])

  const go = (id: string) => {
    setQuery("")
    setFocused(false)
    navigate(`/contacts/${encodeURIComponent(id)}`)
  }

  const filtered = query.trim() ? filterContacts(contacts, query) : []
  const panel = inline.panel
  const open = focused && (filtered.length > 0 || panel.kind !== "none")

  const inputProps = {
    "type": "search",
    "aria-label": "Search @tag",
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
      if (e.key === "Escape") {
        e.stopPropagation()
        dismiss()
        onDismiss?.()
      }
    },
  } satisfies InputHTMLAttributes<HTMLInputElement>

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
        <SearchField ref={input} {...inputProps} />
      ) : (
        <>
          {phone ? (
            <PhoneIcon name="search-field" size={18} color="var(--text-primary)" />
          ) : (
            <Icon name="search" size={18} />
          )}
          <input ref={input} {...inputProps} />
          <span className="ww-search__suffix">.zk.money</span>
        </>
      )}
      {open && (
        <div
          className="ww-search__results"
          id={resultId}
          role="region"
          aria-label="Contact search results"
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
          {panel.kind === "looking-up" && (
            <div className="ww-search__row ww-search__row--static">
              <GradientSpinner size={48} />
              <span className="ww-search__status">Looking up…</span>
            </div>
          )}
          {panel.kind === "add-offer" && (
            <button
              type="button"
              className="zkm-btn-reset ww-search__row"
              aria-label={`Open @${panel.tag}`}
              onClick={() => go(panel.tag)}
            >
              <ListRow
                title={`@${panel.tag}`}
                subtitle="zk.money"
                leading={<IconCircle name="user-follow" glyphSize={24} />}
                trailing={
                  <span className="ww-search__trailing">
                    Not a contact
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
              title="No one found"
              subtitle="Type their full @tag to find them"
              leading={<IconCircle name="user-unfollow" glyphSize={24} />}
            />
          )}
          {panel.kind === "reserved" && (
            <ListRow
              className="ww-search__row ww-search__row--static"
              title={`@${panel.tag} is reserved`}
              subtitle="Not active yet, so it can't receive payments"
              leading={<IconCircle name="user-unfollow" glyphSize={24} />}
            />
          )}
          {panel.kind === "not-upgraded" && (
            <button
              type="button"
              className="zkm-btn-reset ww-search__row"
              aria-label={`Open @${panel.tag}`}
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
                navigate("/contacts")
              }}
            >
              <ListRow
                title="See all contacts"
                subtitle="Your contacts list"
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
    </div>
  )
}
