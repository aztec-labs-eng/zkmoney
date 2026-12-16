import { INDIGO, easeInOut, makeFx, type Fx } from "./overview"

type View = "you" | "chain"

const FIRST_MS = 1200
const CYCLE_MS = 4300
const SWEEP_MS = 1500

type SweepItem = {
  el: Element
  ink: boolean
  l: number
  r: number
  t: number
  b: number
}

type Sweep = {
  t0: number
  dur: number
  x0: number
  x1: number
  y0: number
  y1: number
  x: number
  list: SweepItem[]
  you: boolean
}

/** The vertical light the sweep carries across the scene. */
function drawPortal(fx: Fx, x: number, y0: number, y1: number, a: number) {
  const { ctx, k } = fx
  const mid = (y0 + y1) / 2
  const half = (y1 - y0) / 2
  ctx.save()
  ctx.globalAlpha = a
  ctx.translate(x, mid)
  ctx.scale(0.12, 1)
  const haze = ctx.createRadialGradient(0, 0, 0, 0, 0, half)
  haze.addColorStop(0, "rgba(87,98,234,0.3)")
  haze.addColorStop(1, "rgba(87,98,234,0)")
  ctx.fillStyle = haze
  ctx.fillRect(-half, -half, half * 2, half * 2)
  ctx.restore()
  ctx.save()
  ctx.globalAlpha = a
  const core = ctx.createLinearGradient(0, y0, 0, y1)
  core.addColorStop(0, "rgba(87,98,234,0)")
  core.addColorStop(0.2, INDIGO)
  core.addColorStop(0.8, INDIGO)
  core.addColorStop(1, "rgba(87,98,234,0)")
  ctx.shadowColor = "rgba(87,98,234,0.75)"
  ctx.shadowBlur = 12 * k
  ctx.fillStyle = core
  ctx.fillRect(x - 1.25, y0, 2.5, y1 - y0)
  ctx.shadowBlur = 0
  const hot = ctx.createLinearGradient(0, y0, 0, y1)
  hot.addColorStop(0, "rgba(255,255,255,0)")
  hot.addColorStop(0.5, "rgba(255,255,255,0.85)")
  hot.addColorStop(1, "rgba(255,255,255,0)")
  ctx.fillStyle = hot
  ctx.fillRect(x - 0.4, y0 + half * 0.3, 0.8, half * 1.4)
  ctx.restore()
}

/** The "You see" / "The blockchain sees" switch. Without the script the page shows the blockchain's
 * view. While the demo is on screen it flips between the two views on its own, until a visitor
 * touches the switch, and each flip carries a particle sweep across the scene. */
export function mountPrivacy(root: HTMLElement, reduceMotion: boolean) {
  const demo = root.querySelector<HTMLElement>("[data-privacy-demo]")
  const track = demo?.querySelector<HTMLElement>(".privacy__switch")
  const buttons = Array.from(demo?.querySelectorAll<HTMLButtonElement>("button[data-view]") ?? [])
  if (!demo || !track || buttons.length !== 2) return

  let view = (demo.dataset.view as View) || "chain"

  const moveThumb = () => {
    const active = buttons.find((b) => b.dataset.view === view)
    if (!active) return
    track.style.setProperty("--thumb-x", `${active.offsetLeft}px`)
    track.style.setProperty("--thumb-w", `${active.offsetWidth}px`)
  }

  // The sweep rides over the secrets and the lock; the CSS keeps the blur, shackle and thumb in
  // step with data-view, so the scene stays truthful if the canvas is unavailable.
  const fx = reduceMotion ? null : makeFx(demo, "privacy__fx")
  const ink = Array.from(demo.querySelectorAll<HTMLElement>(".privacy__secret"))
  const shackle = demo.querySelector<SVGElement>(".privacy__shackle")
  const targets: { el: Element; ink: boolean }[] = ink.map((el) => ({ el, ink: true }))
  if (shackle) targets.push({ el: shackle, ink: false })
  let sweep: Sweep | null = null
  let raf = 0
  let last = 0

  const frame = () => {
    const now = performance.now()
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000))
    last = now
    if (!fx) {
      raf = 0
      return
    }
    fx.begin()
    if (sweep) {
      const s = sweep
      const k = Math.min(1, (now - s.t0) / s.dur)
      const x = s.x0 + (s.x1 - s.x0) * easeInOut(k)
      for (const it of s.list) {
        const a = Math.max(it.l, s.x)
        const b = Math.min(it.r, x)
        if (!it.ink || b <= a) continue
        const ih = (it.b - it.t) * 0.6
        const n = (b - a) * ih * (s.you ? 0.006 : 0.02)
        const count = Math.floor(n) + (Math.random() < n % 1 ? 1 : 0)
        for (let i = 0; i < count; i++) {
          const px = a + Math.random() * (b - a)
          const py = it.t + (it.b - it.t) * 0.2 + Math.random() * ih
          if (!s.you && Math.random() < 0.06) {
            fx.emit({
              x: px,
              y: py,
              vx: 30 + Math.random() * 80,
              vy: (Math.random() - 0.5) * 50,
              life: 1.4 + Math.random(),
              size: 11 + Math.random() * 5,
              color: "#a7a8ac",
              glyph: true,
            })
            continue
          }
          fx.emit({
            x: px,
            y: py,
            vx: s.you ? 20 + Math.random() * 120 : 50 + Math.pow(Math.random(), 1.4) * 260,
            vy: (Math.random() - 0.5) * (s.you ? 70 : 130),
            life: s.you ? 0.4 + Math.random() * 0.4 : 0.6 + Math.random() * 0.9,
            size: 0.8 + Math.random() * (s.you ? 1.2 : 1.9),
            color: Math.random() < (s.you ? 0.7 : 0.28) ? INDIGO : "#8e8f95",
          })
        }
      }
      const sparks = Math.floor(dt * 70) + (Math.random() < (dt * 70) % 1 ? 1 : 0)
      for (let i = 0; i < sparks; i++) {
        fx.emit({
          x,
          y: s.y0 + (s.y1 - s.y0) * (0.12 + Math.random() * 0.76),
          vx: (Math.random() - 0.3) * 140,
          vy: (Math.random() - 0.5) * 160,
          life: 0.3 + Math.random() * 0.4,
          size: 0.6 + Math.random() * 0.9,
          color: INDIGO,
        })
      }
      s.x = x
      drawPortal(fx, x, s.y0, s.y1, Math.min(1, k / 0.08, (1 - k) / 0.08))
      if (k >= 1) sweep = null
    }
    fx.step(dt)
    raf = sweep || fx.alive ? requestAnimationFrame(frame) : 0
  }

  const startSweep = (you: boolean) => {
    if (!fx || targets.length === 0) return
    const host = demo.getBoundingClientRect()
    const list = targets.map((target) => {
      const r = target.el.getBoundingClientRect()
      return {
        ...target,
        l: r.left - host.left,
        r: r.right - host.left,
        t: r.top - host.top,
        b: r.bottom - host.top,
      }
    })
    const x0 = Math.min(...list.map((it) => it.l)) - 50
    sweep = {
      t0: performance.now(),
      dur: SWEEP_MS,
      x0,
      x1: Math.max(...list.map((it) => it.r)) + 50,
      y0: Math.min(...list.map((it) => it.t)) - 20,
      y1: Math.max(...list.map((it) => it.b)) + 20,
      x: x0,
      list,
      you,
    }
    if (!raf) {
      last = performance.now()
      raf = requestAnimationFrame(frame)
    }
  }

  const show = (next: View) => {
    const changed = next !== view
    view = next
    demo.dataset.view = next
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.view === next))
    moveThumb()
    if (changed) startSweep(next === "you")
  }

  if (!reduceMotion) track.classList.add("privacy__switch--live")
  moveThumb()
  requestAnimationFrame(() => requestAnimationFrame(() => track.classList.add("privacy__switch--ready")))
  document.fonts?.ready.then(moveThumb)
  new ResizeObserver(moveThumb).observe(track)

  let timer = 0
  let auto = !reduceMotion
  let onScreen = false
  let wasAway = false
  let hovered = false
  let focused = false
  const schedule = (delay = CYCLE_MS, restartOnEntry = false) => {
    window.clearTimeout(timer)
    if (!auto || !onScreen || document.hidden || hovered || focused) return
    if (restartOnEntry) {
      if (wasAway) {
        wasAway = false
        show("chain")
      }
    }
    timer = window.setTimeout(() => {
      show(view === "you" ? "chain" : "you")
      schedule()
    }, delay)
  }
  const stopAuto = () => {
    auto = false
    window.clearTimeout(timer)
  }

  buttons.forEach((b, i) => {
    b.addEventListener("click", () => {
      stopAuto()
      show(b.dataset.view as View)
    })
    b.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
      e.preventDefault()
      const other = buttons[1 - i]
      other.focus()
      stopAuto()
      show(other.dataset.view as View)
    })
  })
  track.addEventListener("focusin", () => {
    focused = true
    schedule()
  })
  track.addEventListener("focusout", (e) => {
    if (track.contains(e.relatedTarget as Node | null)) return
    focused = false
    schedule()
  })
  demo.addEventListener("pointerenter", () => {
    hovered = true
    schedule()
  })
  demo.addEventListener("pointerleave", () => {
    hovered = false
    schedule()
  })

  new IntersectionObserver(
    ([entry]) => {
      const on = entry.intersectionRatio >= 0.35
      if (!on && onScreen) wasAway = true
      onScreen = on
      schedule(FIRST_MS, on)
    },
    { threshold: [0, 0.35] },
  ).observe(demo)
  document.addEventListener("visibilitychange", () => schedule())
}