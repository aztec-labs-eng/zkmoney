import { movementHold } from "../shared/movementHold"
import { invest } from "./invest.copy"

const LOOP = 6600
const COUNT_AT = 750
const COUNT_MS = 700

/**
 * Plays the buy card while it is on screen: the amount types in, the ether counts up, the button
 * confirms and the 3D glyphs float. Hover or keyboard focus pauses it, and using the Buy button
 * stops it for good. Without it, or with reduced motion, the card stays as drawn.
 */
export function mountInvest(root: HTMLElement, reduceMotion: boolean) {
  const stage = root.querySelector<HTMLElement>("[data-invest-stage]")
  const pay = root.querySelector<HTMLElement>("[data-invest-pay]")
  const get = root.querySelector<HTMLElement>("[data-invest-get]")
  const buy = root.querySelector<HTMLElement>("[data-invest-buy]")
  const label = root.querySelector<HTMLElement>("[data-invest-buy-label]")
  if (!stage || !pay || !get || !buy || !label) return
  if (reduceMotion || !("IntersectionObserver" in window)) return

  const target = Number(invest.getValue)
  let elapsed = 0
  let index = 0
  let raf = 0
  let last = 0
  let inView = false
  let hovered = false
  let focused = false
  let stopped = false

  const setBought = (on: boolean) => {
    label.textContent = on ? invest.bought : invest.buy
    buy.classList.toggle("is-done", on)
    root.classList.toggle("invest--bought", on)
  }
  const reset = () => {
    pay.textContent = invest.usdSymbol + "0"
    get.textContent = "0"
    buy.classList.remove("is-press")
    setBought(false)
  }
  const stop = () => {
    stopped = true
    cancelAnimationFrame(raf)
    root.classList.remove("invest--paused")
    pay.textContent = invest.payValue
    get.textContent = invest.getValue
    buy.classList.remove("is-press")
    setBought(true)
  }

  const events: Array<[number, () => void]> = [
    [350, () => (pay.textContent = invest.usdSymbol + "1")],
    [550, () => (pay.textContent = invest.usdSymbol + "10")],
    [COUNT_AT, () => (pay.textContent = invest.payValue)],
    [2000, () => buy.classList.add("is-press")],
    [2240, () => buy.classList.remove("is-press")],
    [2300, () => setBought(true)],
    [4300, () => root.classList.remove("invest--bought")],
  ]

  // The loop stops while the stage is offscreen, held or in a hidden tab.
  const running = () => !stopped && inView && !hovered && !focused && !document.hidden
  const sync = () => {
    const on = inView && !document.hidden
    root.classList.toggle("invest--on", on)
    root.classList.toggle("invest--paused", on && (hovered || focused))
    if (!running() || raf) return
    last = 0
    raf = requestAnimationFrame(frame)
  }

  const frame = (now: number) => {
    if (!running()) {
      raf = 0
      return
    }
    raf = requestAnimationFrame(frame)
    const dt = last ? Math.max(0, now - last) : 0
    last = now
    elapsed += dt
    if (elapsed >= LOOP) {
      elapsed %= LOOP
      index = 0
      reset()
    }
    while (index < events.length && events[index][0] <= elapsed) {
      events[index][1]()
      index++
    }
    if (elapsed >= COUNT_AT && elapsed <= COUNT_AT + COUNT_MS) {
      const k = (elapsed - COUNT_AT) / COUNT_MS
      get.textContent = (target * (1 - (1 - k) ** 3)).toFixed(4)
    } else if (elapsed > COUNT_AT + COUNT_MS && get.textContent !== invest.getValue) {
      get.textContent = invest.getValue
    }
  }

  movementHold(stage, (held) => {
    hovered = held
    sync()
  })
  root.addEventListener("focusin", () => {
    focused = true
    sync()
  })
  root.addEventListener("focusout", (event) => {
    if (root.contains(event.relatedTarget as Node | null)) return
    focused = false
    sync()
  })
  buy.addEventListener("click", stop)
  document.addEventListener("visibilitychange", sync)

  reset()
  new IntersectionObserver(
    ([entry]) => {
      inView = entry.isIntersecting
      sync()
    },
    { threshold: 0.35 },
  ).observe(stage)
}
