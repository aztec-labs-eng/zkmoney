import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useContactsDirectory } from "@obsidion/front-core"
import {
  ContactRow,
  GradientSpinner,
  Icon,
  IconCircle,
  ListRow,
  RowChevron,
  avatarColors,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { filterContacts } from "./contactsView"
import { useInlineContactSearch } from "./useInlineContactSearch"

/**
 * Top-bar @tag search: the Contacts search (local filter + inline registry resolution + add) in a
 * pill with a dropdown of results. Picking a row routes into the contact.
 */
export function TagSearchBar({
  autoFocus = false,
  onDismiss,
}: {
  autoFocus?: boolean
  onDismiss?: () => void
}) {
  const navigate = useNavigate()
  const { contacts, refresh } = useContactsDirectory()
  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const inline = useInlineContactSearch(contacts, query, refresh)

  useEffect(() => {
    if (inline.saveError) showReportableError(new Error(inline.saveError), "contacts:add")
  }, [inline.saveError])

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setFocused(false)
    }
    document.addEventListener("mousedown", onDown)
    return () => document.removeEventListener("mousedown", onDown)
  }, [])

  const go = (id: string) => {
    setQuery("")
    setFocused(false)
    navigate(`/contacts/${encodeURIComponent(id)}`)
  }
  const saveInline = async (tag: string) => {
    const added = await inline.save(tag)
    if (added) go(added.tag)
  }

  const filtered = query.trim() ? filterContacts(contacts, query) : []
  const panel = inline.panel
  const open = focused && (filtered.length > 0 || panel.kind !== "none")

  return (
    <div
      className="ww-search"
      ref={root}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) {
          setFocused(false)
        }
      }}
    >
      <Icon name="search" size={18} />
      <input
        type="search"
        aria-label="Search @tag"
        autoFocus={autoFocus}
        placeholder="Search @tag"
        inputMode="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => setFocused(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setFocused(false)
            onDismiss?.()
          }
        }}
      />
      <span>.zk.money</span>
      {open && (
        <div className="ww-search__results">
          {filtered.map((c) => (
            <ContactRow
              key={c.id}
              className="ww-search__row"
              tag={c.tag}
              name={c.name}
              isL1={c.addressKind === "ethereum-l1"}
              colors={avatarColors(c.tag)}
              onClick={() => go(c.id)}
            />
          ))}
          {panel.kind === "looking-up" && (
            <div className="ww-search__row ww-search__row--static">
              <GradientSpinner size={48} />
              <span className="ww-search__status">Looking up...</span>
            </div>
          )}
          {panel.kind === "add-offer" && (
            <button
              type="button"
              className="zkm-btn-reset ww-search__row"
              disabled={inline.isSaving}
              onClick={() => void saveInline(panel.tag)}
            >
              <ListRow
                title={`@${panel.tag}`}
                subtitle="zk.money"
                leading={<IconCircle name="user-follow" glyphSize={24} />}
                trailing={
                  <span className="ww-search__trailing">
                    {inline.isSaving ? "Adding…" : "Not a contact"}
                    <RowChevron />
                  </span>
                }
              />
            </button>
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
