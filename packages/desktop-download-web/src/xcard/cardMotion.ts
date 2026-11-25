/**
 * The card's motion: odometer reels for the total, one-shot effects, and a burst of particles on
 * one canvas. Effects are skipped where the browser has no Web Animations (jsdom), so callers set
 * the final state first.
 */
import { formatDollars } from "./donateAmount"

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: string | Partial<HTMLElementTagNameMap[K]>,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(
    document.createElement(tag),
    typeof props === "string" ? { className: props } : props,
  )
  node.append(...children)
  return node
}

const EFFECTS = {
  spring: [
    { transform: ["scale(1)", "scale(1.1)", "scale(0.98)", "scale(1)"], offset: [0, 0.3, 0.65, 1] },
    { duration: 700, easing: "ease-out" },
  ],
  fade: [{ opacity: [0.25, 1] }, { duration: 220, easing: "ease-out" }],
  flip: [
    { transform: ["translateY(8px)", "translateY(0)"], opacity: [0, 1] },
    { duration: 320, easing: "ease-out" },
  ],
  brighten: [
    { opacity: [0, 1, 0], offset: [0, 0.25, 1] },
    { duration: 1_400, easing: "ease-out" },
  ],
  shimmer: [
    [
      { transform: "translateX(-120%) skewX(-20deg)", opacity: 0 },
      { opacity: 1, offset: 0.3 },
      { transform: "translateX(320%) skewX(-20deg)", opacity: 0 },
    ],
    { duration: 700, easing: "ease-in-out" },
  ],
  ripple: [
    { transform: ["scale(0.5)", "scale(1.7)"], opacity: [0.7, 0] },
    { duration: 1_100, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" },
  ],
  chip: [
    {
      transform: [
        "translateY(10px) scale(0.6)",
        "translateY(-2px) scale(1.12)",
        "translateY(0) scale(1)",
        "translateY(0) scale(1)",
        "translateY(-30px) scale(1)",
      ],
      opacity: [0, 1, 1, 1, 0],
      offset: [0, 0.18, 0.3, 0.62, 1],
    },
    { duration: 1_600, easing: "ease-out", fill: "forwards" },
  ],
  milestone: [
    {
      transform: ["translateY(6px)", "translateY(0)", "translateY(0)", "translateY(0)"],
      opacity: [0, 1, 1, 0],
      offset: [0, 0.12, 0.85, 1],
    },
    { duration: 2_500, easing: "ease-out", fill: "forwards" },
  ],
} satisfies Record<string, [Keyframe[] | PropertyIndexedKeyframes, KeyframeAnimationOptions]>

/** How long a flourish stays when it does not move. */
const LINGER: Partial<Record<keyof typeof EFFECTS, number>> = { chip: 1_800, milestone: 2_500 }

const animate = (
  node: Element,
  frames: Keyframe[] | PropertyIndexedKeyframes,
  options: KeyframeAnimationOptions,
) => (typeof node.animate === "function" ? node.animate(frames, options) : undefined)

export function play(node: Element, name: keyof typeof EFFECTS) {
  const [frames, options] = EFFECTS[name]
  return animate(node, frames, options)
}

/** A transient `name` element in `parent`, removed once its effect ends. */
export function flourish(
  parent: Element,
  name: "shimmer" | "ripple" | "chip" | "milestone",
  text = "",
  still = false,
): HTMLElement {
  const node = el("span", name, text)
  parent.append(node)
  const run = still ? undefined : play(node, name)
  if (run) run.finished.finally(() => node.remove()).catch(() => undefined)
  else setTimeout(() => node.remove(), LINGER[name] ?? 0)
  return node
}

/** A reel step is the amount's line height, in em; each strip holds 0-9 four times and rests in the third run. */
const STEP_EM = 1.1
const REST = 20
const at = (index: number) => `translateY(${-index * STEP_EM}em)`

/** Draws `dollars` as reels at rest: each digit in a fixed-width window, the marks between. */
export function setReels(amount: Element, dollars: number): void {
  const text = formatDollars(dollars)
  amount.setAttribute("aria-label", text)
  amount.replaceChildren(
    ...[...text].map((char) => {
      if (!/\d/.test(char)) return el("span", "mark", char)
      const strip = el("span", "strip", [..."0123456789".repeat(4)].join("\n"))
      strip.style.transform = at(REST + Number(char))
      const reel = el("span", "reel", strip)
      reel.dataset.digit = char
      return reel
    }),
  )
  for (const child of amount.children) child.setAttribute("aria-hidden", "true")
}

/** A reel that spins up, slows, overshoots its digit a little and settles. */
const spin = (strip: Element, from: number, to: number, delay: number, duration: number) =>
  animate(
    strip,
    [
      { transform: at(from), easing: "cubic-bezier(0.5, 0, 0.25, 1)" },
      { transform: at(to + 0.18), offset: 0.86, easing: "ease-in-out" },
      { transform: at(to) },
    ],
    { duration, delay, fill: "backwards" },
  )?.finished.catch(() => undefined)

const reels = (amount: Element) =>
  [...amount.querySelectorAll<HTMLElement>(".reel")].map(
    (reel) => [reel.firstElementChild!, Number(reel.dataset.digit)] as const,
  )

/** The first total: every reel spins up from 0 after `delay`, staggered so the rightmost lands last. */
export function rollIn(amount: Element, dollars: number, duration = 1_250, delay = 0) {
  setReels(amount, dollars)
  const all = reels(amount)
  return Promise.all(
    all.map(([strip, digit], i) =>
      spin(strip, 0, REST + digit, delay + i * 70, duration - (all.length - 1 - i) * 90),
    ),
  )
}

/** A higher total rolls the changed reels forward; one that gains a digit rolls in quickly from 0. */
export function rollUp(amount: Element, from: number, to: number) {
  const was = String(from)
  if (was.length !== String(to).length) return rollIn(amount, to, 800)
  setReels(amount, to)
  return Promise.all(
    reels(amount).map(([strip, now], i) => {
      const old = Number(was[i])
      if (old === now) return undefined
      return spin(strip, REST + old, REST + now + (now < old ? 10 : 0), i * 40, 750)
    }),
  )
}

const COLORS = ["#A000FF", "#B99CFF", "#7A5CFF", "#0099FF", "#47B3FF", "#56E79D"]

/** Particles on one canvas; the loop runs only while particles live. */
export function particleLayer(canvas: HTMLCanvasElement) {
  let ctx: CanvasRenderingContext2D | null = null
  const live: (Record<"x" | "y" | "vx" | "vy" | "size" | "born" | "life", number> & {
    color: string
  })[] = []
  let running = false
  let last = 0
  const scale = Math.min(globalThis.devicePixelRatio || 1, 2)

  const frame = (now: number) => {
    if (!ctx) return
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

  /** `count` particles rising from the middle of `from`, `power` scaling their reach. */
  return (from: Element, count: number, power: number) => {
    ctx ??= canvas.getContext("2d")
    if (!ctx) return
    const box = canvas.getBoundingClientRect()
    const mid = from.getBoundingClientRect()
    const x = mid.left - box.left + mid.width / 2
    const y = mid.top - box.top + mid.height / 2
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
    if (running) return
    running = true
    last = 0
    canvas.width = canvas.clientWidth * scale
    canvas.height = canvas.clientHeight * scale
    requestAnimationFrame(frame)
  }
}
