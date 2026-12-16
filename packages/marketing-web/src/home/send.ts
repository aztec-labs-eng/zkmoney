import { send } from "./send.copy"
import { mountTabs } from "./tabs"

const PRESS = "send__pressable"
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

/** The steps are tabs that switch the paylink card between creating, sharing and claiming. While
 *  the section is on screen the steps play in turn, each for the length of its bar's fill. That
 *  stops for good once a visitor picks a step, and holds while the pointer or focus is on it. */
export function mountSend(root: HTMLElement, reduceMotion: boolean) {
  const list = root.querySelector<HTMLElement>("[data-send-steps]")
  const card = root.querySelector<HTMLElement>("[data-send-card]")
  const steps = Array.from(root.querySelectorAll<HTMLElement>("[data-send-step]"))
  const states = Array.from(root.querySelectorAll<HTMLElement>("[data-send-state]"))
  if (!list || !card || steps.length === 0 || steps.length !== states.length) return

  const amount = root.querySelector<HTMLElement>("[data-send-amount]")
  const note = root.querySelector<HTMLElement>("[data-send-note]")
  const pill = root.querySelector<HTMLElement>("[data-send-pill]")
  const linkText = root.querySelector<HTMLElement>("[data-send-link]")
  const share = root.querySelector<HTMLElement>("[data-send-share]")
  const message = root.querySelector<HTMLElement>("[data-send-message]")
  const linkMessage = root.querySelector<HTMLElement>("[data-send-link-message]")
  const preview = root.querySelector<HTMLElement>("[data-send-preview]")
  const reply = root.querySelector<HTMLElement>("[data-send-reply]")
  const optionZk = root.querySelector<HTMLElement>("[data-send-option-zk]")
  const receive = root.querySelector<HTMLElement>("[data-send-receive]")
  const receiveLabel = root.querySelector<HTMLElement>("[data-send-receive-label]")
  if (
    !amount ||
    !note ||
    !pill ||
    !linkText ||
    !share ||
    !message ||
    !linkMessage ||
    !preview ||
    !reply ||
    !optionZk ||
    !receive ||
    !receiveLabel
  )
    return

  const amountText = amount.firstChild
  const amountLabel = amount.textContent ?? ""
  const noteText = note.textContent ?? ""
  const linkLabel = linkText.textContent ?? ""
  const receiveText = receiveLabel.textContent ?? ""
  const lengths = [4400, 4000, 5400]
  let current = 0
  let auto = !reduceMotion
  let autoAdvancing = false
  let live = false
  let held = false
  let running = false
  let timers: number[] = []

  const at = (ms: number, run: () => void) => timers.push(window.setTimeout(run, ms))
  const clearTimers = () => {
    timers.forEach(clearTimeout)
    timers = []
  }
  const show = (el: HTMLElement, on: boolean) => el.classList.toggle("is-in", on)
  const setAmount = (value: string) => {
    if (amountText) amountText.nodeValue = `$${value}`
  }
  const setReceived = (on: boolean) => {
    receive.classList.toggle("is-done", on)
    receiveLabel.textContent = on ? `${send.card.received} ${amountLabel}` : receiveText
  }
  const pickZk = (on: boolean) => optionZk.classList.toggle("is-off", !on)
  const pointInCard = (el: HTMLElement) => {
    const host = card.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return {
      x: box.left - host.left + box.width / 2,
      y: box.top - host.top + box.height / 2,
    }
  }
  const tap = (el: HTMLElement) => {
    el.classList.add("is-press")
    at(260, () => el.classList.remove("is-press"))
    const { x, y } = pointInCard(el)
    const dot = Object.assign(document.createElement("span"), { className: "send__tap" })
    dot.setAttribute("aria-hidden", "true")
    dot.style.left = `${x}px`
    dot.style.top = `${y}px`
    card.append(dot)
    const animation = dot.animate?.(
      [
        { opacity: 0, transform: "translate(-50%, -50%) scale(.6)" },
        { opacity: 1, transform: "translate(-50%, -50%) scale(1)", offset: 0.25 },
        { opacity: 0, transform: "translate(-50%, -50%) scale(1.5)" },
      ],
      { duration: 650, easing: "ease-out" },
    )
    if (animation) animation.onfinish = () => dot.remove()
    else dot.remove()
  }

  const beats = [
    {
      length: lengths[0],
      reset() {
        setAmount("0")
        note.textContent = " "
        show(pill, false)
        pill.classList.remove("is-new")
        linkText.textContent = linkLabel
      },
      play() {
        at(400, () => setAmount("5"))
        at(650, () => setAmount("50"))
        ;[...noteText].forEach((_, i) =>
          at(1000 + i * 32, () => (note.textContent = noteText.slice(0, i + 1))),
        )
        at(1950, () => {
          linkText.textContent = send.card.creating
          show(pill, true)
        })
        at(2750, () => {
          linkText.textContent = linkLabel
          pill.classList.add("is-new")
          at(700, () => pill.classList.remove("is-new"))
        })
        at(3500, () => tap(share))
      },
    },
    {
      length: lengths[1],
      reset() {
        ;[message, linkMessage, reply].forEach((el) => show(el, false))
      },
      play() {
        at(350, () => show(message, true))
        at(850, () => show(linkMessage, true))
        at(1800, () => show(reply, true))
        at(3000, () => tap(preview))
      },
    },
    {
      length: lengths[2],
      reset() {
        pickZk(false)
        setReceived(false)
      },
      play() {
        at(900, () => {
          tap(optionZk)
          pickZk(true)
        })
        at(1900, () => tap(receive))
        at(2200, () => setReceived(true))
      },
    },
  ]

  const showState = (index: number) => {
    const from = card.offsetHeight
    states.forEach((state, k) => {
      const on = k === index
      state.classList.toggle("is-on", on)
      state.classList.remove("is-live")
      state.setAttribute("aria-hidden", String(!on))
    })
    if (reduceMotion) return
    const to = card.offsetHeight
    if (from !== to)
      card.animate?.([{ height: `${from}px` }, { height: `${to}px` }], {
        duration: 520,
        easing: "cubic-bezier(0.2, 0.7, 0.2, 1)",
      })
    const state = states[index]
    void state.offsetWidth
    state.classList.add("is-live")
  }

  const activate = (index: number) => {
    current = index
    clearTimers()
    steps.forEach((step, k) => {
      const on = k === index
      step.classList.toggle("is-on", on)
      step.classList.toggle("is-done", k < index)
      step.classList.remove("is-auto")
      if (on && auto && live && !held && !document.hidden) {
        void step.offsetWidth
        step.classList.add("is-auto")
      }
      step.setAttribute("aria-selected", String(on))
      step.tabIndex = on ? 0 : -1
    })
    showState(index)
    if (reduceMotion) return
    beats[index].reset()
    if (!live || document.hidden) return
    beats[index].play()
    if (auto && !held) at(beats[index].length, () => goTo((current + 1) % steps.length))
  }

  const goTo = (index: number) => {
    if (index === current) {
      activate(index)
      return
    }
    autoAdvancing = true
    steps[index].click()
    autoAdvancing = false
  }

  const stop = () => {
    auto = false
    clearTimers()
    steps.forEach((step) => step.classList.remove("is-auto"))
  }

  let wasAway = false
  const sync = () => {
    if (reduceMotion) return
    const on = auto && live && !held && !document.hidden
    root.classList.toggle("is-paused", auto && live && (held || document.hidden))
    if (!live || document.hidden) {
      wasAway = true
      running = false
      clearTimers()
      steps.forEach((step) => step.classList.remove("is-auto"))
      return
    }
    if (!auto) {
      running = false
      return
    }
    if (on && (!running || wasAway)) {
      wasAway = false
      running = true
      activate(0)
    } else if (!on && running) {
      running = false
      clearTimers()
    }
  }

  if (!reduceMotion) {
    root.classList.add("send--motion")
    pill.classList.remove("send__pop")
    pill.classList.add("send__pill--js")
    ;[message, linkMessage, reply].forEach((el) => {
      el.classList.remove("send__pop")
      el.classList.add("send__chat--js")
    })
    ;[share, preview, receive].forEach((el) => el.classList.add(PRESS))
    optionZk.classList.add("send__option--js")
    steps.forEach((step, i) => step.style.setProperty("--send-d", `${lengths[i]}ms`))
  }

  mountTabs(list, steps, states, (index) => {
    if (!autoAdvancing) stop()
    activate(index)
  })
  list.addEventListener(
    "click",
    (e) => {
      const step = (e.target as HTMLElement).closest<HTMLElement>("[data-send-step]")
      if (autoAdvancing || !step) return
      stop()
      if (steps.indexOf(step) === current) activate(current)
    },
    true,
  )
  list.addEventListener(
    "keydown",
    (e) => {
      if (ACTIVATE_KEYS.includes(e.key)) stop()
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
    held = true
    sync()
  })
  root.addEventListener("pointerleave", () => {
    pointerInside = false
    held = false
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
    held = true
    sync()
  })
  root.addEventListener("focusout", (e) => {
    if (root.contains(e.relatedTarget as Node | null)) return
    held = false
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
      live = entry.isIntersecting
      sync()
    },
    { threshold: 0.35 },
  ).observe(card)
}
