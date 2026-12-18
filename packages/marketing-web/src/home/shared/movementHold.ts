/** Tracks a pointer hold only after the pointer actually moves over `root`.
 *
 *  A section can scroll under a stationary pointer without firing a real move. Entering by scroll
 *  therefore does not pause a looping demo; a later mouse move does. */
export function movementHold(root: HTMLElement, onChange: (held: boolean) => void) {
  let inside = false
  let held = false
  let last = { x: -1, y: -1 }

  const set = (next: boolean) => {
    if (held === next) return
    held = next
    onChange(next)
  }

  root.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch") return
    inside = true
    if (event.clientX === last.x && event.clientY === last.y) return
    last = { x: event.clientX, y: event.clientY }
    set(true)
  })
  root.addEventListener("pointerleave", () => {
    inside = false
    set(false)
  })
  document.addEventListener(
    "pointermove",
    (event) => {
      if (inside || event.pointerType === "touch") return
      const box = root.getBoundingClientRect()
      if (
        event.clientX >= box.left &&
        event.clientX <= box.right &&
        event.clientY >= box.top &&
        event.clientY <= box.bottom
      )
        return
      last = { x: event.clientX, y: event.clientY }
    },
    { passive: true },
  )
}
