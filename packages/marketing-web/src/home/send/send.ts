import { mountAutoTabs } from "../shared/autoTabs"
import { mountStepPager } from "../shared/stepPager"
import { send } from "./send.copy"

const PRESS = "send__pressable"

/** The steps are tabs that switch the paylink card between creating, sharing and claiming. While
 *  the section is on screen the steps play in turn, each for the length of its bar's fill. That
 *  stops for good once a visitor picks a step, and holds while the pointer or focus is on it. */
export function mountSend(root: HTMLElement, reduceMotion: boolean) {
  const list = root.querySelector<HTMLElement>("[data-send-steps]")
  const card = root.querySelector<HTMLElement>("[data-send-card]")
  const steps = Array.from(root.querySelectorAll<HTMLElement>("[data-send-step]"))
  const states = Array.from(root.querySelectorAll<HTMLElement>("[data-send-state]"))
  if (!list || !card || steps.length === 0 || steps.length !== states.length) return
  const stage = card.parentElement
  if (!stage) return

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
  const initialAmount = amount.firstChild?.nodeValue?.replace("$", "") ?? "0"
  const noteText = note.textContent ?? ""
  const linkLabel = linkText.textContent ?? ""
  const receiveText = receiveLabel.textContent ?? ""
  const lengths = [4400, 4000, 5400]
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
  const tap = (el: HTMLElement, at: (ms: number, run: () => void) => void) => {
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
      rest() {
        setAmount(initialAmount)
        note.textContent = noteText
        show(pill, true)
        pill.classList.remove("is-new")
        linkText.textContent = linkLabel
      },
      reset() {
        setAmount("0")
        note.textContent = " "
        show(pill, false)
        pill.classList.remove("is-new")
        linkText.textContent = linkLabel
      },
      play(at: (ms: number, run: () => void) => void) {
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
        at(3500, () => tap(share, at))
      },
    },
    {
      length: lengths[1],
      rest() {
        ;[message, linkMessage, reply].forEach((el) => show(el, true))
      },
      reset() {
        ;[message, linkMessage, reply].forEach((el) => show(el, false))
      },
      play(at: (ms: number, run: () => void) => void) {
        at(350, () => show(message, true))
        at(850, () => show(linkMessage, true))
        at(1800, () => show(reply, true))
        at(3000, () => tap(preview, at))
      },
    },
    {
      length: lengths[2],
      rest() {
        pickZk(true)
        setReceived(true)
      },
      reset() {
        pickZk(false)
        setReceived(false)
      },
      play(at: (ms: number, run: () => void) => void) {
        at(900, () => {
          tap(optionZk, at)
          pickZk(true)
        })
        at(1900, () => tap(receive, at))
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

  mountAutoTabs({
    root,
    list,
    tabs: steps,
    tabSelector: "[data-send-step]",
    panels: states,
    stage,
    lengths,
    reduceMotion,
    markDone: true,
    show(index, cycle) {
      showState(index)
      if (reduceMotion) {
        beats[index].rest()
        return
      }
      beats[index].reset()
      if (cycle.playing) beats[index].play(cycle.at)
    },
  })
  mountStepPager(list, steps, reduceMotion)
}
