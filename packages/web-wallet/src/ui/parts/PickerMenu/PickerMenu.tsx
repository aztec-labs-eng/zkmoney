import { useRef, type RefObject } from "react"
import { PickerList, type PickerItem } from "../PickerList/PickerList"
import { usePickerDismiss } from "../usePickerDismiss"
import styles from "./PickerMenu.module.css"

export interface PickerChoices {
  label: string
  items: readonly PickerItem[]
  selected?: string
  onPick: (id: string) => void
  searchLabel?: string
  focusSearch?: boolean
}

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
}: PickerChoices & {
  anchor: RefObject<HTMLElement | null>
  trigger: RefObject<HTMLElement | null>
  onDismiss?: () => void
}) {
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss
  const close = useRef((open: boolean) => {
    if (!open) dismiss.current?.()
  })
  usePickerDismiss(true, close.current, anchor, trigger)
  return (
    <div className={styles.hang}>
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
