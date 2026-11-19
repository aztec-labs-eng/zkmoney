import { useRef, type ReactNode, type RefObject } from "react"
import { usePickerDismiss } from "../usePickerDismiss"
import styles from "./PickerMenu.module.css"

/**
 * A picker's choices, hung under the card that opens them. It is `anchor`'s last child, beside
 * `trigger`: a press outside `anchor`, or Escape with focus back on `trigger`, calls `onDismiss`.
 */
export function PickerMenu({
  anchor,
  trigger,
  onDismiss,
  children,
}: {
  anchor: RefObject<HTMLElement | null>
  trigger: RefObject<HTMLElement | null>
  onDismiss?: () => void
  children: ReactNode
}) {
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss
  const close = useRef((open: boolean) => {
    if (!open) dismiss.current?.()
  })
  usePickerDismiss(true, close.current, anchor, trigger)
  return <div className={styles.menu}>{children}</div>
}
