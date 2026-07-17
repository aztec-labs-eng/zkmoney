/** Pure interpolation helpers. Every scroll-driven visual derives from these, so
 * forward and backward playback are the same function evaluated at different inputs. */

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/** Map p from [a,b] to [0,1], clamped. Safe when a === b (returns 0 below, 1 at/above). */
export function span(p: number, a: number, b: number): number {
  if (b <= a) return p < a ? 0 : 1
  return clamp01((p - a) / (b - a))
}

/** 1 inside [a,b] with eased ramps of width `w` on each side, 0 outside. */
export function window01(p: number, a: number, b: number, w = 0.08): number {
  return easeInOutCubic(span(p, a, a + w)) * (1 - easeInOutCubic(span(p, b - w, b)))
}

export function smoothstep(t: number): number {
  const x = clamp01(t)
  return x * x * (3 - 2 * x)
}

export function easeInOutCubic(t: number): number {
  const x = clamp01(t)
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2
}

export function easeOutCubic(t: number): number {
  const x = clamp01(t)
  return 1 - Math.pow(1 - x, 3)
}

export function easeInCubic(t: number): number {
  const x = clamp01(t)
  return x * x * x
}

export function easeOutQuint(t: number): number {
  const x = clamp01(t)
  return 1 - Math.pow(1 - x, 5)
}

export function easeOutBack(t: number): number {
  const x = clamp01(t)
  const c1 = 1.70158
  const c3 = c1 + 1
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2)
}

export interface RGB {
  r: number
  g: number
  b: number
}

export function hexToRgb(hex: string): RGB {
  const h = hex.replace("#", "")
  const n = parseInt(h.length === 3 ? h.replace(/./g, (c) => c + c) : h, 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

export function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return { r: lerp(a.r, b.r, t), g: lerp(a.g, b.g, t), b: lerp(a.b, b.b, t) }
}

export function rgba(c: RGB, alpha: number): string {
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${alpha})`
}
