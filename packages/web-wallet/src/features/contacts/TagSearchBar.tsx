import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useContactsDirectory } from "@obsidion/front-core"
import { ContactRow, Icon, SearchResultRow, avatarColors } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { filterContacts } from "./contactsView"
import { useInlineContactSearch } from "./useInlineContactSearch"

/**
 * Top-bar @tag search: the Contacts search (local filter + inline registry resolution + add) in a
 * pill with a dropdown of results. Picking a row routes into the contact.
 */
export function TagSearchBar() {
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
    <div className="ww-search" ref={root}>
      <Icon name="search" size={18} />
      <input
        type="search"
        placeholder="Search @tag"
        inputMode="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => setFocused(true)}
        onKeyDown={(e) => e.key === "Escape" && setFocused(false)}
      />
      <span>.zk.money</span>
      {open && (
        <div className="ww-search__results">
          {filtered.map((c) => (
            <ContactRow
              key={c.id}
              tag={c.tag}
              name={c.name}
              isL1={c.addressKind === "ethereum-l1"}
              colors={avatarColors(c.tag)}
              onClick={() => go(c.id)}
            />
          ))}
          {panel.kind === "looking-up" && (
            <div className="ww-search__hint">Looking up @{panel.tag}.zk.money…</div>
          )}
          {panel.kind === "add-offer" && (
            <SearchResultRow
              title={`@${panel.tag}`}
              subtitle={inline.isSaving ? "Adding…" : "zk.money — tap to add"}
              onClick={() => void saveInline(panel.tag)}
            />
          )}
          {panel.kind === "no-user-found" && (
            <div className="ww-search__hint">No user found for @{panel.tag}.zk.money</div>
          )}
        </div>
      )}
    </div>
  )
}
