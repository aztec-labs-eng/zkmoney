import { useRef, useState, type ReactNode } from "react"
import { ClearButton, ComingSoonPill, Icon } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useMenuKeys } from "../useMenuKeys"
import copy from "./PickerList.copy"
import styles from "./PickerList.module.css"

export interface PickerItem {
  id: string
  icon: ReactNode
  title: string
  /** A ticker beside the title. */
  tag?: string
  /** Beside the title, such as a vault's rate. */
  badge?: ReactNode
  /** One detail line: the chain and contract, or how long it takes. */
  detail?: string
  comingSoon?: boolean
  /** Sits at the row's right, before the check. */
  trailing?: ReactNode
  /** Replaces the row's `picker-{id}` test id. */
  testId?: string
  /** Stays in the list whatever the search, such as a way to add what the search missed. */
  pinned?: boolean
}

/** One searchable list for every chain or token pick; the chosen row carries the check. */
export function PickerList({
  items,
  selected,
  onPick,
  searchLabel,
  section,
  label,
  inPane = false,
  autoFocus = false,
}: {
  items: readonly PickerItem[]
  selected?: string
  onPick: (id: string) => void
  /** Unset, the list has no search box. */
  searchLabel?: string
  /** A label over the rows; a function gets the count of rows the search leaves. */
  section?: string | ((shown: number) => string)
  /** The list's name for a screen reader, in place of `section` or `searchLabel`. */
  label?: string
  /** Sits in a flow's pane. */
  inPane?: boolean
  /** The search box takes focus as the list opens, for a menu opened from a field. */
  autoFocus?: boolean
}) {
  const [query, setQuery] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  const keys = useMenuKeys(rows, { value: query, onClear: () => setQuery("") })
  // Rows fade in when the options change; the first ones arrive with the list.
  const ids = items.map((item) => item.id).join("\n")
  const [shownIds, setShownIds] = useState(ids)
  const [swaps, setSwaps] = useState(0)
  if (ids !== shownIds) {
    setShownIds(ids)
    setSwaps(swaps + 1)
  }
  const rowClass = `zkm-btn-reset ${styles.row}${swaps ? ` ${styles.rowIn}` : ""}`
  const needle = query.trim().toLowerCase()
  const shown = needle
    ? items.filter(
        (item) => item.pinned || `${item.title} ${item.tag ?? ""}`.toLowerCase().includes(needle),
      )
    : items
  const heading = typeof section === "function" ? section(shown.length) : section
  return (
    <div className={inPane ? `${styles.list} ${styles.pane}` : styles.list}>
      {searchLabel && (
        <label className={`${styles.search} zkm-field-focus`}>
          <Icon name="search" size={18} />
          <input
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            type="search"
            placeholder={searchLabel}
            aria-label={searchLabel}
            ref={input}
            autoFocus={autoFocus}
            value={query}
            onKeyDown={keys}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <ClearButton
              label={copy.clear}
              size={14}
              onClick={() => {
                setQuery("")
                input.current?.focus()
              }}
            />
          )}
        </label>
      )}
      {needle && shown.length === 0 ? (
        <p className={styles.empty} role="status">
          {fmt(copy.noResults, { query: query.trim() })}
        </p>
      ) : (
        <div
          ref={rows}
          className={styles.rows}
          role="listbox"
          aria-label={label ?? heading ?? searchLabel}
        >
          {heading && <span className={styles.section}>{heading}</span>}
          {shown.map((item) => (
            <button
              key={`${swaps}:${item.id}`}
              type="button"
              role="option"
              className={rowClass}
              data-testid={item.testId ?? `picker-${item.id}`}
              aria-selected={item.id === selected}
              disabled={item.comingSoon}
              onClick={() => onPick(item.id)}
            >
              {item.icon}
              <span className={styles.text}>
                <b>
                  {item.title}
                  {item.tag && <small>{item.tag}</small>}
                  {item.badge && <span className={styles.badge}>{item.badge}</span>}
                </b>
                {item.detail && <small>{item.detail}</small>}
              </span>
              {item.trailing && <span className={styles.trailing}>{item.trailing}</span>}
              {item.comingSoon ? (
                <ComingSoonPill />
              ) : (
                item.id === selected && (
                  <span className={styles.check}>
                    <Icon name="check" size={12} />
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
