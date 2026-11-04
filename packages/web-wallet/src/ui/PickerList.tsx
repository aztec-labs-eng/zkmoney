import { useState, type ReactNode } from "react"
import { ComingSoonPill, Icon } from "@obsidion/web-ds"
import { fmt } from "../lib/fmt"
import copy from "./PickerList.copy"

export interface PickerItem {
  id: string
  icon: ReactNode
  title: string
  /** A ticker beside the title. */
  tag?: string
  /** One detail line: the chain and contract, or how long it takes. */
  detail?: string
  comingSoon?: boolean
}

/** One searchable list for every chain or token pick; the chosen row carries the check. */
export function PickerList({
  items,
  selected,
  onPick,
  searchLabel,
  section,
}: {
  items: readonly PickerItem[]
  selected?: string
  onPick: (id: string) => void
  searchLabel: string
  /** A label over the rows. */
  section?: string
}) {
  const [query, setQuery] = useState("")
  // Rows fade in when the options change; the first ones arrive with the list.
  const ids = items.map((item) => item.id).join("\n")
  const [shownIds, setShownIds] = useState(ids)
  const [swaps, setSwaps] = useState(0)
  if (ids !== shownIds) {
    setShownIds(ids)
    setSwaps(swaps + 1)
  }
  const rowClass = `zkm-btn-reset ww-picker-list__row${swaps ? " ww-picker-list__row--in" : ""}`
  const needle = query.trim().toLowerCase()
  const shown = needle
    ? items.filter((item) => `${item.title} ${item.tag ?? ""}`.toLowerCase().includes(needle))
    : items
  return (
    <div className="ww-picker-list">
      <label className="ww-picker-list__search">
        <Icon name="search" size={18} color="var(--text-secondary)" />
        <input
          type="search"
          placeholder={searchLabel}
          aria-label={searchLabel}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {needle && shown.length === 0 ? (
        <p className="ww-picker-list__empty" role="status">
          {fmt(copy.noResults, { query: query.trim() })}
        </p>
      ) : (
        <div className="ww-picker-list__rows" role="listbox" aria-label={section ?? searchLabel}>
          {section && <span className="ww-picker-list__section">{section}</span>}
          {shown.map((item) => (
            <button
              key={`${swaps}:${item.id}`}
              type="button"
              role="option"
              className={rowClass}
              data-testid={`picker-${item.id}`}
              aria-selected={item.id === selected}
              disabled={item.comingSoon}
              onClick={() => onPick(item.id)}
            >
              {item.icon}
              <span className="ww-picker-list__text">
                <b>
                  {item.title}
                  {item.tag && <small>{item.tag}</small>}
                </b>
                {item.detail && <small>{item.detail}</small>}
              </span>
              {item.comingSoon ? (
                <ComingSoonPill />
              ) : (
                item.id === selected && (
                  <span className="ww-picker-list__check">
                    <Icon name="check" size={12} color="#212121" />
                  </span>
                )
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
