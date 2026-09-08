import { useEffect, useId, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { normalizeTag, useContactsDirectory } from "@obsidion/front-core"
import {
  ContactRow,
  GradientSpinner,
  Icon,
  IconCircle,
  ListRow,
  RowChevron,
  avatarColors,
} from "@obsidion/web-ds"
import { PhoneIcon } from "../../ui/PhoneIcon"
import { usePhoneLayout } from "../../ui/usePhoneLayout"
import { filterContacts } from "./contactsView"
import { useInlineContactSearch } from "./useInlineContactSearch"

/**
 * Top-bar @tag search: the Contacts search (local filter + inline registry resolution + add) in a
 * pill with a dropdown of results. Picking a row routes into the contact.
 */
export function TagSearchBar({
  autoFocus = false,
  onDismiss,
  initialQuery = "",
}: {
  autoFocus?: boolean
  onDismiss?: () => void
  initialQuery?: string
} = {}) {
  const phone = usePhoneLayout()
  const navigate = useNavigate()
  const location = useLocation()
  const input = useRef<HTMLInputElement>(null)
  const consumed = useRef<string | undefined>(undefined)
  const { contacts, refresh } = useContactsDirectory()
  const [query, setQuery] = useState(initialQuery)
  const [focused, setFocused] = useState(false)
  const resultId = useId()
  const navigation = useRef(0)
  const root = useRef<HTMLDivElement>(null)
  const inline = useInlineContactSearch(contacts, query, refresh)

  const dismiss = () => {
    navigation.current += 1
    inline.cancel()
    setFocused(false)
  }
  const dismissRef = useRef(dismiss)
  dismissRef.current = dismiss

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) dismissRef.current()
    }
    document.addEventListener("pointerdown", onDown)
    return () => {
      navigation.current += 1
      document.removeEventListener("pointerdown", onDown)
    }
  }, [])

  useEffect(() => {
    const state = location.state as Record<string, unknown> | null
    if (
      location.pathname !== "/contacts" ||
      typeof state?.searchTag !== "string" ||
      consumed.current === location.key
    )
      return
    consumed.current = location.key
    const { searchTag, ...rest } = state
    const tag = normalizeTag(searchTag as string)
    navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: Object.keys(rest).length ? rest : null },
    )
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
  const saveInline = async (tag: string) => {
    const request = navigation.current
    const added = await inline.save(tag)
    if (added && request === navigation.current) go(added.tag)
  }

  const filtered = query.trim() ? filterContacts(contacts, query) : []
  const panel = inline.panel
  const open = focused && (filtered.length > 0 || panel.kind !== "none")

  return (
    <div
      className="ww-search"
      ref={root}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node))
          dismiss()
      }}
    >
      {phone ? <PhoneIcon name="search-field" size={18} color="#fdfdfd" /> : <Icon name="search" size={18} />}
      <input
        ref={input}
        type="search"
        aria-label="Search @tag"
        aria-controls={open ? resultId : undefined}
        autoFocus={autoFocus}
        placeholder="Search @tag"
        inputMode="search"
        value={query}
        onChange={(e) => {
          navigation.current += 1
          setQuery(e.target.value)
          setFocused(true)
        }}
        onFocus={() => setFocused(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation()
            dismiss()
            onDismiss?.()
          }
        }}
      />
      <span className="ww-search__suffix">.zk.money</span>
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
              tag={c.tag}
              name={c.name}
              isL1={c.addressKind === "ethereum-l1"}
              colors={avatarColors(c.tag)}
              trailing={phone ? <PhoneIcon name="chevron-right" size={16} color="#bfc2d7" /> : undefined}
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
              aria-label={`Add contact @${panel.tag}`}
              aria-disabled={inline.isSaving}
              onClick={() => {
                if (!inline.isSaving) void saveInline(panel.tag)
              }}
            >
              <ListRow
                title={`@${panel.tag}`}
                subtitle="zk.money"
                leading={<IconCircle name="user-follow" glyphSize={24} />}
                trailing={
                  <span className="ww-search__trailing">
                    {inline.isSaving ? "Adding…" : "Not a contact"}
                    {phone ? <PhoneIcon name="chevron-right" size={16} color="#bfc2d7" /> : <RowChevron />}
                  </span>
                }
              />
            </button>
          )}
          {inline.saveError && (
            <p role="alert" className="ww-search__error">
              {inline.saveError}
            </p>
          )}
          {panel.kind === "no-user-found" && (
            <ListRow
              className="ww-search__row ww-search__row--static"
              title="User not found"
              subtitle="To find a user type full @tag"
              leading={<IconCircle name="user-unfollow" glyphSize={24} />}
            />
          )}
        </div>
      )}
    </div>
  )
}
