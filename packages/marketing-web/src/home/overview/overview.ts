import { movementHold } from "../shared/movementHold"

export const INDIGO = "#5762ea"

const GLYPHS = "0123456789abcdef••"
const PHASE_MS = 4300
const FLOW_SECONDS = 1.2
const FIRST_SPAWN = 0.25
const LATER_SPAWN = 1.3

type Point = [number, number]

type Emit = {
  x: number
  y: number
  vx: number
  vy: number
  life: number
  size: number
  color: string
  glyph?: boolean
}

type Particle = Omit<Emit, "glyph"> & { age: number; alpha: number; glyph: string | null }

export type Fx = {
  ctx: CanvasRenderingContext2D
  readonly k: number
  readonly alive: boolean
  emit: (p: Emit) => void
  begin: () => void
  step: (dt: number) => void
}

export const easeInOut = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2)

/** Restarts a one-shot CSS animation on an element. */
export function restart(el: HTMLElement | null, className: string) {
  if (!el) return
  el.classList.remove(className)
  void el.offsetWidth
  el.classList.add(className)
}

/** A small canvas particle field sized to its host. Both motion sections share it. */
export function makeFx(host: HTMLElement, className: string): Fx | null {
  const canvas = document.createElement("canvas")
  const ctx = canvas.getContext("2d")
  if (!ctx) return null
  canvas.className = className
  canvas.setAttribute("aria-hidden", "true")
  host.append(canvas)

  const parts: Particle[] = []
  let w = 0
  let h = 0
  let k = 0

  return {
    ctx,
    get k() {
      return k
    },
    get alive() {
      return parts.length > 0
    },
    emit(p) {
      parts.push({
        age: 0,
        alpha: 1,
        ...p,
        glyph: p.glyph ? GLYPHS[Math.floor(Math.random() * GLYPHS.length)] : null,
      })
    },
    begin() {
      const next = Math.min(window.devicePixelRatio || 1, 2)
      if (next !== k || host.offsetWidth !== w || host.offsetHeight !== h) {
        k = next
        w = host.offsetWidth
        h = host.offsetHeight
        canvas.width = Math.round(w * k)
        canvas.height = Math.round(h * k)
      }
      ctx.setTransform(k, 0, 0, k, 0, 0)
      ctx.clearRect(0, 0, w, h)
    },
    step(dt) {
      const drag = Math.exp(-dt * 1.6)
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i]
        p.age += dt
        if (p.age >= p.life) {
          parts.splice(i, 1)
          continue
        }
        p.vx *= drag
        p.vy *= drag
        p.x += p.vx * dt
        p.y += p.vy * dt
        const t = p.age / p.life
        ctx.globalAlpha = p.alpha * (t < 0.12 ? t / 0.12 : 1 - (t - 0.12) / 0.88)
        ctx.fillStyle = p.color
        if (p.glyph) {
          ctx.font = `600 ${p.size}px "Sen", system-ui, sans-serif`
          ctx.fillText(p.glyph, p.x, p.y)
        } else {
          ctx.beginPath()
          ctx.arc(p.x, p.y, p.size * (1 - 0.5 * t), 0, Math.PI * 2)
          ctx.fill()
        }
      }
      ctx.globalAlpha = 1
    },
  }
}

type FlowPath = { curves: Point[][]; tail: Point[] | null; split: number }

type Flow = { i: number; t0: number; out: boolean; crossed: boolean }

/** Layout x of an element relative to an ancestor's padding box, ignoring transforms. */
function offsetWithin(el: HTMLElement, ancestor: HTMLElement) {
  let x = 0
  let node: HTMLElement | null = el
  while (node && node !== ancestor) {
    x += node.offsetLeft
    node = node.offsetParent as HTMLElement | null
  }
  return x
}

/** The x part of the CSS `translate` property, which the junction uses to center itself. */
function translateOf(el: HTMLElement) {
  const value = getComputedStyle(el).translate
  if (!value || value === "none") return 0
  const x = value.trim().split(/\s+/)[0]
  const n = parseFloat(x) || 0
  return x.endsWith("%") ? (n / 100) * el.offsetWidth : n
}

/** The x of the connector junction where the network lines meet. */
function junctionX(flow: HTMLElement, svgs: readonly SVGSVGElement[], links: HTMLElement) {
  const svg = svgs.find((s) => getComputedStyle(s).display !== "none")
  const tail = svg?.querySelector<SVGPathElement>("path.overview__tail")
  const box = svg?.viewBox.baseVal
  if (!svg || !tail || !box) return undefined
  const p = tail.getPointAtLength(0)
  const r = svg.getBoundingClientRect()
  const flowRect = flow.getBoundingClientRect()
  return r.left - flowRect.left + p.x * (r.width / box.width) - links.offsetLeft
}

/** The flow card's headline types between adding and sending while the card mirrors: the network
 * pills and the balance trade sides, the connectors flip, and particles sweep along them. The
 * markup is the resting "Add money from" state, so the section reads complete without the script. */
import { overview } from "./overview.copy"

export function mountOverview(root: HTMLElement, reduceMotion: boolean) {
  const flow = root.querySelector<HTMLElement>("[data-overview-flow]")
  if (!flow) return

  const heading = root.querySelector<HTMLHeadingElement>("#overview-title")
  const links = flow.querySelector<HTMLElement>(".overview__links")
  const balance = flow.querySelector<HTMLElement>(".overview__balance")
  const line = flow.querySelector<HTMLElement>(".overview__line")
  const glow = flow.querySelector<HTMLElement>(".overview__glow")
  const networks = Array.from(flow.querySelectorAll<HTMLElement>(".overview__network"))
  const svgs = Array.from(flow.querySelectorAll<SVGSVGElement>("svg.overview__lines"))
  if (!links || !balance || networks.length === 0 || svgs.length === 0) return
  if (reduceMotion || !("IntersectionObserver" in window)) {
    const seam = junctionX(flow, svgs, links)
    if (seam !== undefined) {
      line?.style.setProperty("--seam-add", `${seam}px`)
      glow?.style.setProperty("--seam-add", `${seam}px`)
    }
    return
  }

  // The second headline line stays as written; only the first line types.
  let verb: HTMLSpanElement | null = null
  let caret: HTMLSpanElement | null = null
  if (heading) {
    const lines = Array.from(heading.childNodes)
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent?.trim() ?? "")
      .filter(Boolean)
    verb = document.createElement("span")
    verb.className = "overview__verb"
    verb.textContent = lines[0] ?? ""
    caret = document.createElement("span")
    caret.className = "overview__caret"
    caret.setAttribute("aria-hidden", "true")
    heading.replaceChildren(
      verb,
      caret,
      document.createTextNode(" "),
      document.createElement("br"),
      document.createTextNode(lines[1] ?? ""),
    )
  }

  let typing = 0
  const typeTo = (to: string) => {
    if (!verb || !caret) return
    const id = ++typing
    const from = verb.textContent ?? ""
    if (from === to) return
    caret.className = "overview__caret is-typing"
    const erase = () => {
      if (id !== typing || !verb || !caret) return
      if (verb.textContent) {
        verb.textContent = verb.textContent.slice(0, -1)
        window.setTimeout(erase, 34)
        return
      }
      window.setTimeout(type, 200)
    }
    const type = () => {
      if (id !== typing || !verb || !caret) return
      if (verb.textContent!.length < to.length) {
        verb.textContent = to.slice(0, verb.textContent!.length + 1)
        window.setTimeout(type, 64)
        return
      }
      caret.className = "overview__caret is-done"
    }
    erase()
  }

  const movers = [...networks, balance]
  movers.forEach((el, i) => {
    el.classList.add("overview__mover")
    el.style.setProperty("--move-delay", `${i < 6 ? i * 45 : 120}ms`)
  })
  svgs.forEach((svg) => svg.classList.add("overview__flow-svg"))

  // Mirror the cards around the flow's center. The seam sits on the connector junction: right of
  // the left-hand card in Add, left of the right-hand card in Send, with the card clear of it.
  let centerX = flow.clientWidth / 2
  const measure = () => {
    const style = getComputedStyle(flow)
    const padLeft = parseFloat(style.paddingLeft) || 0
    const padRight = parseFloat(style.paddingRight) || 0
    centerX = padLeft + (flow.clientWidth - padLeft - padRight) / 2
    for (const el of movers) {
      const visualLeft = offsetWithin(el, flow) + translateOf(el)
      const dx = 2 * centerX - 2 * visualLeft - el.offsetWidth
      el.style.setProperty("--dx", `${dx}px`)
    }
    const linksLeft = links.getBoundingClientRect().left - flow.getBoundingClientRect().left
    for (const svg of svgs) svg.style.transformOrigin = `${centerX - linksLeft}px 50%`
    if (line && glow) {
      const seamAdd = junctionX(flow, svgs, links) ?? offsetWithin(balance, flow) - links.offsetLeft
      const seamSend = 2 * centerX - seamAdd - 2 * links.offsetLeft
      line.style.setProperty("--seam-add", `${seamAdd}px`)
      line.style.setProperty("--seam-send", `${seamSend}px`)
      glow.style.setProperty("--seam-add", `${seamAdd}px`)
      glow.style.setProperty("--seam-send", `${seamSend}px`)
    }
  }

  let paths: FlowPath | null = null
  const sample = () => {
    const svg = svgs.find((s) => getComputedStyle(s).display !== "none")
    if (!svg) {
      paths = null
      return
    }
    const box = svg.viewBox.baseVal
    const lr = links.getBoundingClientRect()
    const fr = flow.getBoundingClientRect()
    const ox = lr.left - fr.left
    const oy = lr.top - fr.top
    const sx = lr.width / box.width
    const sy = lr.height / box.height
    const all = Array.from(svg.querySelectorAll<SVGPathElement>("path"))
    const tailEl = svg.querySelector<SVGPathElement>("path.overview__tail")
    const take = (path: SVGPathElement, n: number) => {
      const length = path.getTotalLength()
      return Array.from({ length: n + 1 }, (_, i) => {
        const q = path.getPointAtLength((length * i) / n)
        return [ox + q.x * sx, oy + q.y * sy] as Point
      })
    }
    paths = {
      curves: all.filter((p) => p !== tailEl).map((p) => take(p, 80)),
      tail: tailEl ? take(tailEl, 12) : null,
      split: tailEl ? 0.84 : 0.85,
    }
  }

  const at = (i: number, u: number, mirror: boolean): Point => {
    const set = paths!
    const onTail = set.tail !== null && u >= set.split
    const list = onTail ? set.tail! : set.curves[i]
    const local = set.tail ? (onTail ? (u - set.split) / (1 - set.split) : u / set.split) : u
    const f = local * (list.length - 1)
    const j = Math.min(list.length - 2, Math.floor(f))
    const t = f - j
    const x = list[j][0] + (list[j + 1][0] - list[j][0]) * t
    const y = list[j][1] + (list[j + 1][1] - list[j][1]) * t
    return [mirror ? 2 * centerX - x : x, y]
  }

  const fx = makeFx(flow, "overview__fx")
  let out = false
  let flows: Flow[] = []
  let spawnAt: number[] = []
  let phaseT = 0
  let clock = 0
  let raf = 0
  let phaseTimers: number[] = []
  let last = 0
  let onScreen = false
  let wasAway = false
  let hovered = false
  let focused = false

  const plan = (first: boolean) => {
    spawnAt = networks.map(
      (_, i) => (first ? FIRST_SPAWN : LATER_SPAWN) + i * 0.18 + Math.random() * 0.5,
    )
  }

  const burst = (x: number, y: number, glyphs: number) => {
    if (!fx) return
    for (let i = 0; i < 14; i++) {
      const a = (Math.random() - 0.5) * Math.PI * 1.2
      const v = 40 + Math.random() * 140
      fx.emit({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        life: 0.35 + Math.random() * 0.45,
        size: 0.7 + Math.random() * 1.2,
        color: Math.random() < 0.65 ? INDIGO : "#8e8f95",
      })
    }
    for (let i = 0; i < glyphs; i++)
      fx.emit({
        x: x + 4,
        y: y + (Math.random() - 0.5) * 16,
        vx: 4 + Math.random() * 14,
        vy: (Math.random() < 0.5 ? -1 : 1) * (30 + Math.random() * 50),
        life: 1.1 + Math.random() * 0.8,
        size: 10 + Math.random() * 4,
        color: "#a7a8ac",
        glyph: true,
      })
    restart(line, "is-hit")
    restart(glow, "is-hit")
  }

  const setPhase = (next: boolean) => {
    out = next
    typeTo(out ? overview.titleAlt : overview.titleA)
    for (const svg of svgs) {
      svg.classList.add("is-fading")
      phaseTimers.push(
        window.setTimeout(() => svg.classList.toggle("is-flipped", out), 300),
        window.setTimeout(() => svg.classList.remove("is-fading"), 1000),
      )
    }
    flow.classList.toggle("overview__flow--out", out)
  }

  const frame = () => {
    const now = performance.now()
    const elapsed = Math.max(0, (now - last) / 1000)
    // Particles keep a small step so they never jump. The phase follows the wall clock, so the
    // headline still flips on time when the browser drops frames.
    const dt = Math.min(0.05, elapsed)
    last = now
    clock += dt
    phaseT += elapsed
    if (!paths) sample()
    if (phaseT * 1000 >= PHASE_MS) {
      phaseT = 0
      setPhase(!out)
      plan(false)
    }
    if (fx && paths && phaseT < PHASE_MS / 1000 - FLOW_SECONDS - 0.4) {
      spawnAt.forEach((t, i) => {
        if (phaseT < t) return
        flows.push({ i, t0: clock, out, crossed: false })
        spawnAt[i] = t + 1.2 + Math.random()
      })
    }

    fx?.begin()
    if (fx && paths) {
      const ctx = fx.ctx
      flows = flows.filter((f) => {
        const k = (clock - f.t0) / FLOW_SECONDS
        if (k >= 1) {
          if (f.out) restart(networks[f.i], "is-hit")
          else restart(balance, "is-hit")
          return false
        }
        const u = easeInOut(k)
        const pos = (v: number) => at(f.i, f.out ? 1 - v : v, f.out)
        const side = f.out ? u < 1 - paths!.split : u >= paths!.split
        if (paths!.tail && !f.crossed && u >= (f.out ? 1 - paths!.split : paths!.split)) {
          f.crossed = true
          const [px, py] = at(f.i, paths!.split, f.out)
          burst(px, py, f.out ? 0 : 3)
        }
        for (let j = 7; j >= 0; j--) {
          const v = u - j * 0.014
          if (v < 0) continue
          const [x, y] = pos(v)
          ctx.globalAlpha = j === 0 ? 1 : 0.5 * (1 - j / 8)
          ctx.fillStyle = side ? INDIGO : "#6a6b71"
          ctx.beginPath()
          ctx.arc(x, y, j === 0 ? 3.4 : 2.6 * (1 - j / 10), 0, Math.PI * 2)
          ctx.fill()
        }
        if (side) {
          const [x, y] = pos(u)
          const g = ctx.createRadialGradient(x, y, 0, x, y, 12)
          g.addColorStop(0, "rgba(87,98,234,0.35)")
          g.addColorStop(1, "rgba(87,98,234,0)")
          ctx.globalAlpha = 1
          ctx.fillStyle = g
          ctx.fillRect(x - 12, y - 12, 24, 24)
        }
        return true
      })
      ctx.globalAlpha = 1
    }
    fx?.step(dt)

    raf = onScreen && !hovered && !focused && !document.hidden ? requestAnimationFrame(frame) : 0
  }

  const sync = () => {
    const run = onScreen && !hovered && !focused && !document.hidden
    if (run && wasAway) {
      wasAway = false
      phaseT = 0
      clock = 0
      flows = []
      out = false
      phaseTimers.forEach((timer) => window.clearTimeout(timer))
      phaseTimers = []
      for (const svg of svgs) svg.classList.remove("is-flipped", "is-fading")
      flow.classList.remove("overview__flow--out")
      plan(true)
      typeTo(overview.titleA)
    }
    if (run && !raf) {
      last = performance.now()
      raf = requestAnimationFrame(frame)
    } else if (!run && raf) {
      cancelAnimationFrame(raf)
      raf = 0
    }
  }

  movementHold(root, (held) => {
    hovered = held
    sync()
  })
  root.addEventListener("focusin", () => {
    focused = true
    sync()
  })
  root.addEventListener("focusout", (e) => {
    if (root.contains(e.relatedTarget as Node | null)) return
    focused = false
    sync()
  })

  measure()
  sample()
  plan(true)
  new ResizeObserver(() => {
    measure()
    paths = null
    sample()
  }).observe(flow)
  window.addEventListener("resize", () => {
    paths = null
    measure()
    sample()
  })
  document.fonts?.ready.then(() => {
    measure()
    paths = null
    sample()
  })

  new IntersectionObserver(
    ([entry]) => {
      if (!entry.isIntersecting && onScreen) wasAway = true
      onScreen = entry.isIntersecting
      sync()
    },
    { threshold: 0.3 },
  ).observe(flow)
  document.addEventListener("visibilitychange", sync)
}
