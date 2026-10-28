import { useEffect, useRef, useState } from "react"
import type { ContactRow as ContactRowData } from "@obsidion/front-core"
import {
  ContactRow,
  GradientSpinner,
  Icon,
  IconCircle,
  ListRow,
  RowChevron,
  avatarColors,
} from "@obsidion/web-ds"
import { filterContacts } from "./contactsView"
import { useInlineContactSearch } from "./useInlineContactSearch"

/**
 * The Contacts search (local filter + inline registry resolution + add) as a picker: typing lists
 * matching tagged L2 contacts, an unknown @tag offers to add it, and picking a row hands the
 * contact to `onPick` instead of routing into it.
 */
export function ContactPicker({
  contacts,
  refreshContacts,
  exclude,
  placeholder,
  onPick,
}: {
  contacts: ContactRowData[]
  refreshContacts: () => Promise<void>
  /** Lower-cased L2 addresses already picked (and the user's own). */
  exclude: Set<string>
  placeholder: string
  onPick: (row: ContactRowData) => void
}) {
  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const inline = useInlineContactSearch(contacts, query, refreshContacts)

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setFocused(false)
    }
    document.addEventListener("mousedown", onDown)
    return () => document.removeEventListener("mousedown", onDown)
  }, [])

  const pick = (row: ContactRowData) => {
    setQuery("")
    setFocused(false)
    onPick(row)
  }
  const saveInline = async (tag: string) => {
    const added = await inline.save(tag)
    if (added) {
      pick({
        id: added.tag,
        name: added.tag,
        tag: added.tag,
        address: added.address,
        addressKind: "aztec-l2",
      })
    }
  }

  const pickable = contacts.filter(
    (c) => c.addressKind === "aztec-l2" && c.tag !== "" && !exclude.has(c.address.toLowerCase()),
  )
  const filtered = filterContacts(pickable, query)
  const panel = inline.panel
  const open = focused && (filtered.length > 0 || panel.kind !== "none")

  return (
    <div className="ww-picker" ref={root}>
      <label className="ww-picker__field">
        <Icon name="search" size={18} />
        <input
          type="search"
          placeholder={placeholder}
          inputMode="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setFocused(true)}
          onKeyDown={(e) => e.key === "Escape" && setFocused(false)}
        />
      </label>
      {open && (
        <div className="ww-picker__results">
          {filtered.map((c) => (
            <ContactRow
              key={c.id}
              className="ww-picker__row"
              tag={c.tag}
              name={c.name}
              colors={avatarColors(c.tag)}
              onClick={() => pick(c)}
            />
          ))}
          {panel.kind === "looking-up" && (
            <div className="ww-picker__row ww-picker__row--static">
              <GradientSpinner size={40} />
              <span className="ww-picker__status">Looking up...</span>
            </div>
          )}
          {panel.kind === "add-offer" && (
            <button
              type="button"
              className="zkm-btn-reset ww-picker__row"
              disabled={inline.isSaving}
              onClick={() => void saveInline(panel.tag)}
            >
              <ListRow
                title={`@${panel.tag}`}
                subtitle="zk.money"
                leading={<IconCircle name="user-follow" glyphSize={24} />}
                trailing={
                  <span className="ww-picker__trailing">
                    {inline.isSaving ? "Adding…" : "Add and invite"}
                    <RowChevron />
                  </span>
                }
              />
            </button>
          )}
          {panel.kind === "no-user-found" && (
            <ListRow
              className="ww-picker__row ww-picker__row--static"
              title="User not found"
              subtitle="To find a user type the full @tag"
              leading={<IconCircle name="user-unfollow" glyphSize={24} />}
            />
          )}
        </div>
      )}
    </div>
  )
}
