/**
 * The card's motion: odometer reels for the total, a spring, a shimmer, a green ripple, a "+$N"
 * chip, and a burst of particles. Everything moves by transform and opacity, but the particles,
 * which draw on one canvas. Each effect does nothing where the browser has no Web Animations
 * (jsdom), so the final state is always set first.
 */
import { formatDollars } from "./donateAmount"

/** One reel step: the amount's line height, in em. */
const STEP_EM = 1.1
/** Each reel holds 0–9 four times; a digit at rest sits in the third run. */
const RUNS = 4
const REST = 20

const animate = (el: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) =>
  typeof el.animate === "function" ? el.animate(keyframes, options) : undefined

const at = (index: number) => `translateY(${-index * STEP_EM}em)`

function reel(digit: number): HTMLElement {
  const strip = document.createElement("span")
  strip.className = "strip"
  strip.textContent = Array.from({ length: RUNS * 10 }, (_, i) => i % 10).join("\n")
  strip.style.transform = at(REST + digit)
  const box = document.createElement("span")
  box.className = "reel"
  box.dataset.digit = String(digit)
  box.append(strip)
  return box
}

/** Draws `dollars` as reels at rest: each digit in a fixed-width window, the marks between. */
export function setReels(amount: Element, dollars: number): void {
  const text = formatDollars(dollars)
  amount.setAttribute("aria-label", text)
  amount.replaceChildren(
    ...[...text].map((char) => {
      if (/\d/.test(char)) return reel(Number(char))
      const mark = document.createElement("span")
      mark.className = "mark"
      mark.textContent = char
      return mark
    }),
  )
  for (const child of amount.children) child.setAttribute("aria-hidden", "true")
}

const strips = (amount: Element) => [...amount.querySelectorAll<HTMLElement>(".strip")]

/** A reel that spins up, slows, overshoots its digit a little and settles. */
function spin(strip: HTMLElement, from: number, to: number, delay: number, duration: number) {
  return animate(
    strip,
    [
      { transform: at(from), easing: "cubic-bezier(0.5, 0, 0.25, 1)" },
      { transform: at(to + 0.18), offset: 0.86, easing: "ease-in-out" },
      { transform: at(to) },
    ],
    { duration, delay, fill: "backwards" },
  )?.finished
}

const settled = (runs: (Promise<unknown> | undefined)[]) =>
  Promise.all(runs.map((run) => run?.catch(() => undefined))).then(() => undefined)

/**
 * The first total: every reel spins up from 0 after `delay`, staggered from the left, and the
 * rightmost lands last. Until it starts, each reel shows 0.
 */
export function rollIn(
  amount: Element,
  dollars: number,
  duration = 1_250,
  delay = 0,
): Promise<void> {
  setReels(amount, dollars)
  const all = strips(amount)
  return settled(
    all.map((strip, i) => {
      const digit = Number(strip.parentElement?.dataset.digit)
      return spin(strip, 0, REST + digit, delay + i * 70, duration - (all.length - 1 - i) * 90)
    }),
  )
}

/**
 * A higher total: the changed reels roll forward to their new digit. When the number gains a digit
 * the layout changes anyway, so every reel rolls in quickly from 0.
 */
export function rollUp(amount: Element, from: number, to: number): Promise<void> {
  const before = formatDollars(from)
  const after = formatDollars(to)
  if (before.length !== after.length) return rollIn(amount, to, 800)
  const old = [...before].filter((char) => /\d/.test(char)).map(Number)
  setReels(amount, to)
  return settled(
    strips(amount).map((strip, i) => {
      const was = old[i]!
      const now = Number(strip.parentElement?.dataset.digit)
      if (was === now) return undefined
      return spin(strip, REST + was, REST + now + (now < was ? 10 : 0), i * 40, 750)
    }),
  )
}

/** The total swells and springs back. */
export function spring(el: Element, peak = 1.1): void {
  animate(
    el,
    [
      { transform: "scale(1)" },
      { transform: `scale(${peak})`, offset: 0.3 },
      { transform: "scale(0.98)", offset: 0.65 },
      { transform: "scale(1)" },
    ],
    { duration: 700, easing: "ease-out" },
  )
}

/** A band of light across the number. */
export function shimmer(row: Element, delay = 0): void {
  const band = document.createElement("span")
  band.className = "shimmer"
  row.append(band)
  const run = animate(
    band,
    [
      { transform: "translateX(-120%) skewX(-20deg)", opacity: 0 },
      { opacity: 1, offset: 0.3 },
      { transform: "translateX(320%) skewX(-20deg)", opacity: 0 },
    ],
    { duration: 700, delay, easing: "ease-in-out", fill: "backwards" },
  )
  if (run) run.finished.finally(() => band.remove()).catch(() => undefined)
  else band.remove()
}

/** A soft green glow that ripples out behind the number. */
export function ripple(row: Element): void {
  const glow = document.createElement("span")
  glow.className = "ripple"
  row.prepend(glow)
  const run = animate(
    glow,
    [
      { transform: "scale(0.5)", opacity: 0.7 },
      { transform: "scale(1.7)", opacity: 0 },
    ],
    { duration: 1_100, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" },
  )
  if (run) run.finished.finally(() => glow.remove()).catch(() => undefined)
  else glow.remove()
}

/** The "+$N" chip beside the total: it springs up, then drifts away. Still, it just shows. */
export function chip(row: Element, text: string, still: boolean): void {
  const tag = document.createElement("span")
  tag.className = "chip"
  tag.textContent = text
  tag.setAttribute("aria-hidden", "true")
  row.append(tag)
  const run = still
    ? undefined
    : animate(
        tag,
        [
          { transform: "translateY(10px) scale(0.6)", opacity: 0 },
          { transform: "translateY(-2px) scale(1.12)", opacity: 1, offset: 0.18 },
          { transform: "translateY(0) scale(1)", opacity: 1, offset: 0.3 },
          { transform: "translateY(0) scale(1)", opacity: 1, offset: 0.62 },
          { transform: "translateY(-30px) scale(1)", opacity: 0 },
        ],
        { duration: 1_600, easing: "ease-out", fill: "forwards" },
      )
  if (run) run.finished.finally(() => tag.remove()).catch(() => undefined)
  else setTimeout(() => tag.remove(), 1_800)
}

/** A short swap for reduced motion: the new value fades in. */
export function fade(el: Element): void {
  animate(el, [{ opacity: 0.25 }, { opacity: 1 }], { duration: 220, easing: "ease-out" })
}

/** The count flips to its new value. */
export function flip(el: Element): void {
  animate(
    el,
    [
      { transform: "translateY(8px)", opacity: 0 },
      { transform: "translateY(0)", opacity: 1 },
    ],
    { duration: 320, easing: "ease-out" },
  )
}

/** A brief brightening of the whole card. */
export function brighten(layer: Element): void {
  animate(layer, [{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }], {
    duration: 1_400,
    easing: "ease-out",
  })
}

interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  color: string
  born: number
  life: number
}

const COLORS = ["#A000FF", "#B99CFF", "#7A5CFF", "#0099FF", "#47B3FF", "#56E79D"]

/**
 * Particles rising from behind the total, on one canvas. The loop runs only while particles live
 * and pauses while the tab is hidden.
 */
export function particleLayer(canvas: HTMLCanvasElement) {
  let ctx: CanvasRenderingContext2D | null | undefined
  const live: Particle[] = []
  let running = false
  let last = 0
  const scale = Math.min(globalThis.devicePixelRatio || 1, 2)

  const fit = () => {
    canvas.width = canvas.clientWidth * scale
    canvas.height = canvas.clientHeight * scale
  }

  const frame = (now: number) => {
    if (!ctx) return
    if (document.hidden) {
      running = false
      document.addEventListener("visibilitychange", resume, { once: true })
      return
    }
    const dt = Math.min(0.05, (now - (last || now)) / 1_000)
    last = now
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    for (let i = live.length - 1; i >= 0; i--) {
      const p = live[i]!
      const age = (now - p.born) / p.life
      if (age >= 1) {
        live.splice(i, 1)
        continue
      }
      p.vy += 40 * dt
      p.x += p.vx * dt
      p.y += p.vy * dt
      ctx.globalAlpha = Math.max(0, 1 - age) * 0.95
      ctx.fillStyle = p.color
      ctx.beginPath()
      ctx.arc(p.x * scale, p.y * scale, p.size * scale * (1 - age * 0.4), 0, Math.PI * 2)
      ctx.fill()
    }
    if (live.length > 0) requestAnimationFrame(frame)
    else {
      running = false
      ctx.clearRect(0, 0, canvas.width, canvas.height)
    }
  }

  function resume() {
    if (running || live.length === 0) return
    running = true
    last = 0
    requestAnimationFrame(frame)
  }

  return {
    /** `count` particles from (x, y) in the canvas's own pixels, `power` scaling their reach. */
    burst(x: number, y: number, count: number, power = 1) {
      if (!ctx) {
        if (typeof canvas.getContext !== "function") return
        try {
          ctx = canvas.getContext("2d")
        } catch {
          return
        }
      }
      if (!ctx) return
      if (!running) fit()
      const now = performance.now()
      for (let i = 0; i < count; i++) {
        const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 0.9
        const speed = (90 + Math.random() * 150) * power
        live.push({
          x: x + (Math.random() - 0.5) * 120,
          y: y + (Math.random() - 0.5) * 20,
          vx: Math.cos(angle) * speed * 0.6,
          vy: Math.sin(angle) * speed,
          size: 1.5 + Math.random() * 2.5 * power,
          color: COLORS[i % COLORS.length]!,
          born: now + Math.random() * 120,
          life: 900 + Math.random() * 600,
        })
      }
      resume()
    },
  }
}
