import { useRef, type RefObject } from "react"
import { PickerList, type PickerItem } from "../PickerList/PickerList"
import { usePickerDismiss } from "../usePickerDismiss"
import styles from "./PickerMenu.module.css"

/** What a picker offers: its rows, the one chosen, and the name a screen reader gives the list. */
export interface PickerChoices {
  label: string
  items: readonly PickerItem[]
  selected?: string
  onPick: (id: string) => void
  /** Unset, the menu has no search box. */
  searchLabel?: string
  /** False leaves focus on the trigger when the menu opens, instead of in the search box. */
  focusSearch?: boolean
}

/**
 * A picker's choices, hung under the card that opens them. It is `anchor`'s last child, beside
 * `trigger`: a press outside `anchor`, or Escape with focus back on `trigger`, calls `onDismiss`.
 * A pick puts focus back on `trigger` too.
 */
export function PickerMenu({
  anchor,
  trigger,
  onDismiss,
  label,
  items,
  selected,
  onPick,
  searchLabel,
  focusSearch = true,
  className,
}: PickerChoices & {
  anchor: RefObject<HTMLElement | null>
  trigger: RefObject<HTMLElement | null>
  onDismiss?: () => void
  /** Where the menu hangs, in place of under the whole card. */
  className?: string
}) {
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss
  const close = useRef((open: boolean) => {
    if (!open) dismiss.current?.()
  })
  usePickerDismiss(true, close.current, anchor, trigger)
  return (
    <div className={className ? `${styles.hang} ${className}` : styles.hang}>
      <div className={`zkm-menu-surface ${styles.menu}`}>
        <PickerList
          label={label}
          items={items}
          selected={selected}
          searchLabel={searchLabel}
          autoFocus={!!searchLabel && focusSearch && matchMedia("(hover: hover)").matches}
          onPick={(id) => {
            trigger.current?.focus()
            onPick(id)
          }}
        />
      </div>
    </div>
  )
}
