/** Turns a list of items into tabs, one per panel. The items keep their heading and text, which
 *  name and describe each tab. `show` swaps the panels when the selection changes. */
export function mountTabs(
  list: HTMLElement,
  tabs: HTMLElement[],
  panels: HTMLElement[],
  show: (index: number) => void,
) {
  let current = Math.max(
    0,
    tabs.findIndex((tab) => tab.classList.contains("is-on")),
  )
  list.setAttribute("role", "tablist")

  const select = (index: number, focus = false) => {
    tabs.forEach((tab, k) => {
      tab.classList.toggle("is-on", k === index)
      tab.setAttribute("aria-selected", String(k === index))
      tab.tabIndex = k === index ? 0 : -1
    })
    if (focus) tabs[index].focus()
    if (index === current) return
    current = index
    show(index)
  }

  tabs.forEach((tab, i) => {
    const head = tab.querySelector("h3")
    const text = tab.querySelector("p")
    tab.setAttribute("role", "tab")
    tab.setAttribute("aria-controls", panels[i].id)
    if (head) tab.setAttribute("aria-labelledby", head.id)
    if (text) tab.setAttribute("aria-describedby", text.id)
    panels[i].setAttribute("role", "tabpanel")
    if (head) panels[i].setAttribute("aria-labelledby", head.id)
    tab.addEventListener("click", () => select(i))
    tab.addEventListener("keydown", (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
      let next: number | undefined
      if (step) next = (i + step + tabs.length) % tabs.length
      else if (e.key === "Home") next = 0
      else if (e.key === "End") next = tabs.length - 1
      else if (e.key === "Enter" || e.key === " ") next = i
      if (next === undefined) return
      e.preventDefault()
      select(next, true)
    })
  })
  select(current)
}

/** Calls `play` once, the first time `target` is mostly in view. */
export function onFirstView(target: HTMLElement, play: () => void) {
  if (!("IntersectionObserver" in window)) return play()
  const io = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return
      io.disconnect()
      play()
    },
    { threshold: 0.35 },
  )
  io.observe(target)
}
