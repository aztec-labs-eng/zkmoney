import { movementHold } from "./movementHold"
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
  playing: boolean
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

  const select = (index: number) => {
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
      if (restart) {
        if (current !== 0) select(0)
        else activate(0)
      } else activate(current)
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

  movementHold(root, (held) => {
    pointerHeld = held
    sync()
  })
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
