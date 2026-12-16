/** The three steps as an accordion: one step open at a time. While the section is on screen the
 *  steps open in turn, each for the length of its bar's fill; that stops for good once a visitor
 *  opens a step, and holds while the pointer or focus is on the list. */
export function mountHow(root: HTMLElement, reduceMotion: boolean) {
  const list = root.querySelector<HTMLElement>("[data-steps]")
  const steps = Array.from(root.querySelectorAll<HTMLElement>("[data-step]"))
  const toggles = steps.map((s) => s.querySelector<HTMLButtonElement>(".how__toggle"))
  if (!list || steps.length === 0 || toggles.some((t) => !t)) return

  let current = 0
  const open = (i: number) => {
    current = i
    steps.forEach((step, k) => {
      step.classList.toggle("is-open", k === i)
      toggles[k]?.setAttribute("aria-expanded", String(k === i))
    })
  }
  open(0)

  toggles.forEach((toggle, i) =>
    toggle?.addEventListener("click", () => {
      list.classList.remove("is-auto")
      open(i)
    }),
  )

  if (reduceMotion || !("IntersectionObserver" in window)) return

  // The open step's bar fill drives the turn: when it ends, the next step opens.
  list.addEventListener("animationend", (e) => {
    if (e.animationName !== "how-fill" || !list.classList.contains("is-auto")) return
    open((current + 1) % steps.length)
  })

  let onScreen = false
  let held = false
  const sync = () => list.classList.toggle("is-paused", !onScreen || held || document.hidden)
  const hold = (on: boolean) => () => {
    held = on
    sync()
  }
  list.addEventListener("pointerenter", hold(true))
  list.addEventListener("pointerleave", hold(false))
  list.addEventListener("focusin", hold(true))
  list.addEventListener("focusout", hold(false))
  document.addEventListener("visibilitychange", sync)

  let started = false
  new IntersectionObserver(
    ([entry]) => {
      if (!entry) return
      onScreen = entry.isIntersecting
      sync()
      if (!onScreen || started) return
      started = true
      list.classList.add("is-auto")
    },
    { threshold: 0.4 },
  ).observe(list)
}
