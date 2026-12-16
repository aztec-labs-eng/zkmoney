/** Turns a list of items into tabs, one per panel. The items keep their heading and text, which
 *  name and describe each tab. `show` swaps the panels when the selection changes. Receive uses it
 *  too. */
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

/** The steps are tabs that switch the paylink card between creating, sharing and claiming. */
export function mountSend(root: HTMLElement, reduceMotion: boolean) {
  const list = root.querySelector<HTMLElement>("[data-send-steps]")
  const card = root.querySelector<HTMLElement>("[data-send-card]")
  const steps = Array.from(root.querySelectorAll<HTMLElement>("[data-send-step]"))
  const states = Array.from(root.querySelectorAll<HTMLElement>("[data-send-state]"))
  if (!list || !card || steps.length === 0 || steps.length !== states.length) return

  let seen = false
  const play = (state: HTMLElement) => {
    state.classList.remove("is-live")
    if (reduceMotion || !seen) return
    void state.offsetWidth
    state.classList.add("is-live")
  }

  const show = (index: number) => {
    const from = card.offsetHeight
    states.forEach((state, k) => {
      state.classList.toggle("is-on", k === index)
      state.classList.remove("is-live")
    })
    if (reduceMotion) return
    const to = card.offsetHeight
    if (from !== to)
      card.animate([{ height: `${from}px` }, { height: `${to}px` }], {
        duration: 520,
        easing: "cubic-bezier(0.2, 0.7, 0.2, 1)",
      })
    play(states[index])
  }

  root.classList.add("send--tabs")
  if (!reduceMotion) root.classList.add("send--motion")
  mountTabs(list, steps, states, show)
  onFirstView(card, () => {
    seen = true
    const live = states.find((state) => state.classList.contains("is-on"))
    if (live) play(live)
  })
}
