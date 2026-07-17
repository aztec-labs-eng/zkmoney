import { clamp01, lerp, rgba, type RGB } from "../engine/math"
import { rng } from "../engine/seeded"
import { FONT_STACK, P } from "./palette"

export interface View {
  w: number
  h: number
  /** Ambient time in seconds. Only ever drives sub-pixel breathing/shimmer. */
  t: number
  /** Focus point: where the note rests. */
  fx: number
  fy: number
  /** Base note radius. */
  r: number
  mobile: boolean
}

export function makeView(w: number, h: number, t: number): View {
  const mobile = w < 720
  return {
    w,
    h,
    t,
    fx: mobile ? w * 0.5 : w * 0.6,
    fy: mobile ? h * 0.33 : h * 0.42,
    r: Math.min(Math.max(Math.min(w, h) * 0.105, 44), 104),
    mobile,
  }
}

export function mix(a: RGB, b: RGB, t: number): RGB {
  return { r: lerp(a.r, b.r, t), g: lerp(a.g, b.g, t), b: lerp(a.b, b.b, t) }
}

/** Brand hue along the purple→cyan gradient. */
export function brand(t: number): RGB {
  return mix(P.purple, P.blue, clamp01(t))
}

export function glowDot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: RGB,
  alpha: number,
): void {
  if (alpha <= 0.003 || radius <= 0) return
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius)
  g.addColorStop(0, rgba(color, alpha))
  g.addColorStop(0.55, rgba(color, alpha * 0.35))
  g.addColorStop(1, rgba(color, 0))
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)
  ctx.fill()
}

export function line(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: RGB,
  alpha: number,
  width = 1,
): void {
  if (alpha <= 0.003) return
  ctx.strokeStyle = rgba(color, alpha)
  ctx.lineWidth = width
  ctx.beginPath()
  ctx.moveTo(x1, y1)
  ctx.lineTo(x2, y2)
  ctx.stroke()
}

/** Line revealed from its start toward its end by `reveal` (0..1). */
export function partialLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  reveal: number,
  color: RGB,
  alpha: number,
  width = 1,
): void {
  const t = clamp01(reveal)
  if (t <= 0) return
  line(ctx, x1, y1, lerp(x1, x2, t), lerp(y1, y2, t), color, alpha, width)
}

export function label(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  alpha: number,
  size = 12,
  color: RGB = P.textDim,
  weight = 500,
  align: CanvasTextAlign = "center",
): void {
  if (alpha <= 0.003) return
  ctx.font = `${weight} ${size}px ${FONT_STACK}`
  ctx.fillStyle = rgba(color, alpha)
  ctx.textAlign = align
  ctx.textBaseline = "middle"
  ctx.fillText(text, x, y)
}

export interface NoteState {
  x: number
  y: number
  r: number
  /** 0 sealed .. 1 fully open (facets separated, interior exposed). */
  open: number
  /** Overall opacity. */
  alpha: number
  /** 0..1 how "assembled" the note is (birth). */
  formed: number
  /** Rotation offset in radians. */
  rot?: number
  /** Interior detail intensity (0 hides interior points). */
  interior?: number
  /** Ambient time for breathing. */
  t: number
  /** Brand-hue position 0 purple .. 1 cyan. */
  hue?: number
}

const NOTE_SIDES = 6
const INTERIOR = [
  { a: 0.9, d: 0.42, s: 2.6 },
  { a: 2.4, d: 0.3, s: 2.1 },
  { a: 3.7, d: 0.5, s: 1.8 },
  { a: 4.9, d: 0.26, s: 2.4 },
  { a: 5.9, d: 0.47, s: 1.7 },
]

function vertices(x: number, y: number, r: number, rot: number, spread: number): [number, number][] {
  const pts: [number, number][] = []
  for (let i = 0; i < NOTE_SIDES; i++) {
    const a = rot + (i / NOTE_SIDES) * Math.PI * 2 - Math.PI / 2
    const rr = r * (1 + spread * 0.34)
    pts.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr])
  }
  return pts
}

/** The journey's central object: a sealed, faceted note of light. Deterministic in
 * all inputs; `t` only breathes scale by <2% and precesses interior points slowly. */
export function drawNote(ctx: CanvasRenderingContext2D, n: NoteState): void {
  if (n.alpha <= 0.004) return
  const breathe = 1 + Math.sin(n.t * 0.9) * 0.014
  const r = n.r * breathe * (0.35 + 0.65 * n.formed)
  const rot = (n.rot ?? 0) + Math.sin(n.t * 0.22) * 0.02
  const hue = n.hue ?? 0.5
  const open = clamp01(n.open)
  const interior = n.interior ?? 1

  // Halo
  glowDot(ctx, n.x, n.y, r * 3.1, brand(hue), 0.10 * n.alpha * n.formed)
  glowDot(ctx, n.x, n.y, r * 1.5, brand(1 - hue), 0.10 * n.alpha * n.formed)

  const outer = vertices(n.x, n.y, r, rot, open)

  // Interior points (the private contents) + their web
  if (interior > 0.01 && n.formed > 0.15) {
    const ia = n.alpha * interior * (0.35 + 0.65 * open) * n.formed
    const pts: [number, number][] = INTERIOR.map((q) => {
      const a = q.a + n.t * 0.11
      const d = r * q.d * (0.72 + open * 0.35)
      return [n.x + Math.cos(a) * d, n.y + Math.sin(a) * d]
    })
    for (let i = 0; i < pts.length; i++) {
      const [px, py] = pts[i]
      const c = brand((i / pts.length) * 0.9)
      glowDot(ctx, px, py, INTERIOR[i].s * 4.4, c, 0.34 * ia)
      ctx.fillStyle = rgba(P.text, 0.85 * ia)
      ctx.beginPath()
      ctx.arc(px, py, INTERIOR[i].s * 0.62, 0, Math.PI * 2)
      ctx.fill()
      const [qx, qy] = pts[(i + 2) % pts.length]
      line(ctx, px, py, qx, qy, c, 0.16 * ia, 0.7)
    }
  }

  // Facet spokes (from center to vertices) — visible when opening
  if (open > 0.02) {
    for (let i = 0; i < outer.length; i++) {
      line(ctx, n.x, n.y, outer[i][0], outer[i][1], brand(hue), 0.14 * n.alpha * open, 0.8)
    }
  }

  // Shell — two nested strokes with gradient
  const grad = ctx.createLinearGradient(n.x - r, n.y - r, n.x + r, n.y + r)
  grad.addColorStop(0, rgba(P.purple, 0.95 * n.alpha * n.formed))
  grad.addColorStop(1, rgba(P.blue, 0.95 * n.alpha * n.formed))
  ctx.strokeStyle = grad
  ctx.lineWidth = 1.6
  ctx.beginPath()
  outer.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)))
  ctx.closePath()
  ctx.stroke()

  const innerR = r * 0.62 * (1 - open * 0.3)
  const inner = vertices(n.x, n.y, innerR, rot + Math.PI / NOTE_SIDES, 0)
  ctx.strokeStyle = rgba(brand(hue), 0.4 * n.alpha * n.formed * (1 - open * 0.55))
  ctx.lineWidth = 1
  ctx.beginPath()
  inner.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)))
  ctx.closePath()
  ctx.stroke()

  // Sealed-core shimmer
  if (open < 0.35) {
    const coreA = (0.35 - open) / 0.35
    const g2 = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, innerR)
    g2.addColorStop(0, rgba(P.text, 0.10 * n.alpha * coreA * n.formed))
    g2.addColorStop(1, rgba(brand(hue), 0))
    ctx.fillStyle = g2
    ctx.beginPath()
    ctx.arc(n.x, n.y, innerR, 0, Math.PI * 2)
    ctx.fill()
  }
}

/** Person marker: gradient disc + initial + tag underneath. */
export function drawAvatar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  initial: string,
  tag: string,
  alpha: number,
  huePair: [number, number] = [0, 1],
): void {
  if (alpha <= 0.004) return
  const g = ctx.createLinearGradient(x - radius, y - radius, x + radius, y + radius)
  g.addColorStop(0, rgba(brand(huePair[0]), 0.85 * alpha))
  g.addColorStop(1, rgba(brand(huePair[1]), 0.85 * alpha))
  glowDot(ctx, x, y, radius * 2.4, brand((huePair[0] + huePair[1]) / 2), 0.16 * alpha)
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)
  ctx.fill()
  label(ctx, initial, x, y + 0.5, alpha, radius * 1.05, P.text, 700)
  if (tag) label(ctx, tag, x, y + radius + 15, alpha * 0.9, 12.5, P.textDim, 600)
}

/** Deterministic pseudo-hex string for fictional addresses. */
export function fakeHex(seedLabel: string, len: number): string {
  const r = rng(seedLabel)
  const chars = "0123456789abcdef"
  let out = ""
  for (let i = 0; i < len; i++) out += chars[Math.floor(r() * 16)]
  return out
}

/** Background dust: seeded star points, slight parallax on global progress. */
export function drawDust(
  ctx: CanvasRenderingContext2D,
  view: View,
  globalP: number,
  alpha: number,
): void {
  const r = rng("dust")
  const count = view.mobile ? 42 : 70
  for (let i = 0; i < count; i++) {
    const px = r() * view.w
    const depth = 0.25 + r() * 0.75
    const py = (r() * (view.h * 1.4) - globalP * 26 * depth + view.h * 1.4) % (view.h * 1.4)
    const size = r() * 1.3 + 0.3
    const tw = 0.55 + 0.45 * Math.sin(view.t * (0.4 + depth) + i * 1.7)
    ctx.fillStyle = rgba(P.textDim, 0.10 * alpha * depth * tw)
    ctx.beginPath()
    ctx.arc(px, py - view.h * 0.2, size, 0, Math.PI * 2)
    ctx.fill()
  }
}
