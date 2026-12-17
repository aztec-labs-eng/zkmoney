import { mountTabs } from "./tabs"

const ACTIVATE_KEYS = [
  "Enter",
  " ",
  "ArrowRight",
  "ArrowDown",
  "ArrowLeft",
  "ArrowUp",
  "Home",
  "End",
]

type AutoTabCycle = {
  /** Whether the selected panel should animate. */
  playing: boolean
  /** Schedules a beat of the selected panel; the next selection clears it. */
  at: (ms: number, run: () => void) => void
}

type AutoTabs = {
  root: HTMLElement
  list: HTMLElement
  tabs: HTMLElement[]
  panels: HTMLElement[]
  stage: HTMLElement
  lengths: number[]
  reduceMotion: boolean
  show: (index: number, cycle: AutoTabCycle) => void
  markDone?: boolean
  tabSelector?: string
}

/** The tabs play their panels in turn while the stage is on screen, each for its bar's duration.
 *  That stops for good once a visitor picks a tab, and holds while the pointer or focus is on the
 *  section. Both demo sections share this so their autoplay and its pauses behave the same. */
export function mountAutoTabs({
  root,
  list,
  tabs,
  panels,
  stage,
  lengths,
  reduceMotion,
  show,
  markDone = false,
  tabSelector = "[role=tab]",
}: AutoTabs) {
  let current = 0
  let auto = !reduceMotion
  let autoAdvancing = false
  let manual = false
  let live = false
  let pointerHeld = false
  let focusHeld = false
  const held = () => pointerHeld || focusHeld
  let running = false
  let wasAway = false
  let timers: number[] = []

  const at = (ms: number, run: () => void) => timers.push(window.setTimeout(run, ms))
  const clearTimers = () => {
    timers.forEach((timer) => window.clearTimeout(timer))
    timers = []
  }

  const activate = (index: number) => {
    current = index
    clearTimers()
    const playing = !reduceMotion && live && !document.hidden
    const autoOn = playing && auto && !held()
    tabs.forEach((tab, k) => {
      const on = k === index
      tab.classList.toggle("is-on", on)
      if (markDone) tab.classList.toggle("is-done", k < index)
      tab.classList.remove("is-auto")
      if (on && autoOn) {
        void tab.offsetWidth
        tab.classList.add("is-auto")
      }
      tab.setAttribute("aria-selected", String(on))
      tab.tabIndex = on ? 0 : -1
    })
    show(index, { playing, at })
    if (autoOn) at(lengths[index], () => goTo((current + 1) % tabs.length))
  }

  const goTo = (index: number) => {
    if (manual) return
    if (index === current) {
      activate(index)
      return
    }
    autoAdvancing = true
    tabs[index].click()
    autoAdvancing = false
  }

  const stop = () => {
    auto = false
    clearTimers()
    tabs.forEach((tab) => tab.classList.remove("is-auto"))
  }

  const sync = () => {
    if (reduceMotion) return
    const on = auto && live && !held() && !document.hidden
    root.classList.toggle("is-paused", auto && live && (held() || document.hidden))
    if (!live || document.hidden) {
      wasAway = true
      running = false
      clearTimers()
      tabs.forEach((tab) => tab.classList.remove("is-auto"))
      return
    }
    if (!auto) {
      running = false
      return
    }
    if (on && (!running || wasAway)) {
      const restart = wasAway
      wasAway = false
      running = true
      activate(restart ? 0 : current)
    } else if (!on && running) {
      running = false
      clearTimers()
    }
  }

  mountTabs(list, tabs, panels, (index) => {
    if (!autoAdvancing) stop()
    activate(index)
  })
  list.addEventListener(
    "click",
    (event) => {
      const tab = (event.target as HTMLElement).closest<HTMLElement>(tabSelector)
      if (autoAdvancing || !tab) return
      manual = true
      stop()
      if (tabs.indexOf(tab) === current) activate(current)
    },
    true,
  )
  list.addEventListener(
    "keydown",
    (event) => {
      if (ACTIVATE_KEYS.includes(event.key)) stop()
    },
    true,
  )

  // A section can scroll under a still pointer. Only an actual pointer move over it pauses the
  // autoplay; entering it by scrolling does not.
  let pointerInside = false
  let lastPointer = { x: -1, y: -1 }
  root.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch") return
    pointerInside = true
    if (event.clientX === lastPointer.x && event.clientY === lastPointer.y) return
    lastPointer = { x: event.clientX, y: event.clientY }
    pointerHeld = true
    sync()
  })
  root.addEventListener("pointerleave", () => {
    pointerInside = false
    pointerHeld = false
    sync()
  })
  // Scrolling under a still pointer does not re-arm the pause. The next real move outside the
  // section records where the pointer went.
  document.addEventListener(
    "pointermove",
    (event) => {
      if (pointerInside || event.pointerType === "touch") return
      const box = root.getBoundingClientRect()
      if (
        event.clientX >= box.left &&
        event.clientX <= box.right &&
        event.clientY >= box.top &&
        event.clientY <= box.bottom
      )
        return
      lastPointer = { x: event.clientX, y: event.clientY }
    },
    { passive: true },
  )
  root.addEventListener("focusin", () => {
    focusHeld = true
    sync()
  })
  root.addEventListener("focusout", (event) => {
    if (root.contains(event.relatedTarget as Node | null)) return
    focusHeld = false
    sync()
  })
  document.addEventListener("visibilitychange", sync)

  activate(0)
  if (reduceMotion) return
  if (!("IntersectionObserver" in window)) {
    live = true
    sync()
    return
  }
  new IntersectionObserver(
    ([entry]) => {
      if (!entry) return
      if (!entry.isIntersecting && live) wasAway = true
      live = entry.isIntersecting
      sync()
    },
    { threshold: 0.35 },
  ).observe(stage)
}
