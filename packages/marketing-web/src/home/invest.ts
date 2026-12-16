import { invest } from "./invest.copy"

/**
 * Plays the buy card while it is on screen: the amount types in, the ether counts up, the button
 * confirms and the 3D glyphs float. Without it, or with reduced motion, the card stays as drawn.
 */
export function mountInvest(root: HTMLElement, reduceMotion: boolean) {
  const stage = root.querySelector<HTMLElement>("[data-invest-stage]")
  const pay = root.querySelector<HTMLElement>("[data-invest-pay]")
  const get = root.querySelector<HTMLElement>("[data-invest-get]")
  const buy = root.querySelector<HTMLElement>("[data-invest-buy]")
  const label = root.querySelector<HTMLElement>("[data-invest-buy-label]")
  if (!stage || !pay || !get || !buy || !label) return
  if (reduceMotion || !("IntersectionObserver" in window)) return

  const digits = invest.payValue.slice(invest.usdSymbol.length)
  const target = Number(invest.getValue)
  let timers: number[] = []
  let ticking = 0
  let inView = false

  const at = (ms: number, run: () => void) => timers.push(window.setTimeout(run, ms))
  const setBought = (on: boolean) => {
    label.textContent = on ? invest.bought : invest.buy
    buy.classList.toggle("is-done", on)
    root.classList.toggle("invest--bought", on)
  }
  const countUp = (ms: number) => {
    const t0 = performance.now()
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms)
      get.textContent = (target * (1 - (1 - k) ** 3)).toFixed(4)
      if (k < 1) ticking = requestAnimationFrame(step)
    }
    ticking = requestAnimationFrame(step)
  }
  const play = () => {
    pay.textContent = invest.usdSymbol + "0"
    get.textContent = "0"
    setBought(false)
    for (let i = 1; i <= digits.length; i++)
      at(150 + 200 * i, () => (pay.textContent = invest.usdSymbol + digits.slice(0, i)))
    at(150 + 200 * digits.length, () => countUp(700))
    at(2000, () => buy.classList.add("is-press"))
    at(2240, () => buy.classList.remove("is-press"))
    at(2300, () => setBought(true))
    at(4300, () => root.classList.remove("invest--bought"))
    at(6600, play)
  }
  // Offscreen or in a hidden tab, the loop stops and the card rests as drawn.
  const sync = () => {
    timers.forEach(clearTimeout)
    timers = []
    cancelAnimationFrame(ticking)
    buy.classList.remove("is-press")
    pay.textContent = invest.payValue
    get.textContent = invest.getValue
    setBought(false)
    const on = inView && !document.hidden
    root.classList.toggle("invest--on", on)
    if (on) play()
  }

  new IntersectionObserver(
    ([entry]) => {
      inView = entry.isIntersecting
      sync()
    },
    { threshold: 0.35 },
  ).observe(stage)
  document.addEventListener("visibilitychange", sync)
}
