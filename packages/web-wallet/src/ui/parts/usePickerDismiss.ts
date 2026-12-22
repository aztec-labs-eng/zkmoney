import type { RefObject } from "react"
import { useDomEffect } from "./useDomEffect"

export function usePickerDismiss(
  open: boolean,
  setOpen: (open: boolean) => void,
  anchorRef: RefObject<HTMLElement | null>,
  triggerRef: RefObject<HTMLElement | null>,
) {
  useDomEffect(() => {
    if (!open) return
    anchorRef.current?.lastElementChild?.scrollIntoView?.({ block: "nearest" })
    const onDown = (event: MouseEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      if (event.target instanceof HTMLInputElement && event.target.value) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener("mousedown", onDown, true)
    document.addEventListener("keydown", onKey, true)
    return () => {
      document.removeEventListener("mousedown", onDown, true)
      document.removeEventListener("keydown", onKey, true)
    }
  }, [open, setOpen, anchorRef, triggerRef])
}
