import { clamp01, easeInOutCubic, lerp, span, window01 } from "../engine/math"
import type { View } from "./draw"

/** Screen-space pose of a note. The 3D stage renders it as the faceted gem; the
 * 2D fallback renders it with drawNote. Pure in (view, progress) — both scroll
 * directions and every layer read the same numbers. */
export interface NotePose {
  x: number
  y: number
  /** Radius in px. */
  r: number
  /** 0 sealed .. 1 facets separated. */
  open: number
  alpha: number
  /** 0..1 assembly (hero birth). */
  formed: number
  /** Brand hue 0 purple .. 1 cyan. */
  hue: number
  /** 0..1 folded flat into the paylink capsule. */
  flatten: number
}

export interface ScenePoses {
  main: NotePose
  mini?: NotePose
}

const base = (v: View): NotePose => ({
  x: v.fx,
  y: v.fy,
  r: v.r,
  open: 0,
  alpha: 1,
  formed: 1,
  hue: 0.5,
  flatten: 0,
})

/* ---- Shared per-scene layout anchors (also used by the 2D overlay) ---- */

export function tagsLayout(v: View) {
  const gap = v.mobile ? Math.min(v.r * 3, v.w * 0.32) : Math.min(v.r * 2.7, v.w * 0.16)
  const youX = v.mobile ? v.w * 0.5 - gap : Math.max(v.fx - gap, v.w * 0.47)
  const aliceX = v.mobile ? v.w * 0.5 + gap : Math.min(v.fx + gap, v.w * 0.93)
  const py = v.mobile ? v.fy + v.r * 2.6 : v.fy + v.r * 1.15
  return { youX, aliceX, py }
}

export function linksLayout(v: View) {
  const bubbleY = v.mobile ? v.fy + v.r * 0.6 : v.fy + v.r * 1.1
  const sendX = v.mobile ? v.w * 0.5 - Math.min(v.r * 2.2, v.w * 0.26) : Math.max(v.fx - v.r * 2.1, v.w * 0.5)
  const recvX = v.mobile ? v.w * 0.5 + Math.min(v.r * 2.2, v.w * 0.26) : Math.min(v.fx + v.r * 2.5, v.w * 0.92)
  const bw = Math.min(v.r * 2.6, v.w * 0.3)
  return { bubbleY, sendX, recvX, bw, bh: 46 }
}

export function bridgeLayout(v: View) {
  const gateX = v.mobile ? v.w * 0.2 : v.w * 0.82
  const gateY = v.mobile ? v.fy - v.r * 1.8 : v.fy
  return { gateX, gateY }
}

export function trustLayout(v: View) {
  const lift = 0 // filled per-progress in the pose fn; layout is static parts only
  void lift
  const baseY = v.mobile ? v.h * 0.235 : v.fy + v.r * 1.6
  const gapY = v.mobile ? 27 : 42
  const spanW = v.mobile ? v.w * 0.76 : Math.min(v.w * 0.6, 480)
  const lx = v.mobile ? v.w * 0.5 : v.fx
  return { baseY, gapY, spanW, lx }
}

export function normalLayout(v: View) {
  const cx = v.mobile ? v.w * 0.5 : v.fx
  return { cx, cy: v.fy, scale: Math.min(v.w, v.h) }
}

/** Sequential, non-overlapping mini-note flights for the constellation scene. */
export const NORMAL_FLIGHTS: { from: [number, number]; to: [number, number]; start: number; end: number }[] = [
  { from: [-0.3, -0.16], to: [0.3, -0.2], start: 0.2, end: 0.33 },
  { from: [0.3, -0.2], to: [0.27, 0.2], start: 0.35, end: 0.48 },
  { from: [-0.24, 0.22], to: [-0.3, -0.16], start: 0.5, end: 0.63 },
  { from: [0.27, 0.2], to: [-0.24, 0.22], start: 0.65, end: 0.78 },
]

/* ---- Pose functions, one per chapter ---- */

function heroPose(v: View, p: number): ScenePoses {
  return { main: { ...base(v), formed: 0.62 + 0.38 * easeInOutCubic(span(p, 0.0, 0.3)) } }
}

function exposurePose(v: View, p: number): ScenePoses {
  return { main: { ...base(v), open: easeInOutCubic(span(p, 0.06, 0.3)) } }
}

function privacyPose(v: View, p: number): ScenePoses {
  return { main: { ...base(v), open: 1 - easeInOutCubic(span(p, 0.5, 0.8)) } }
}

function proofPose(v: View, p: number): ScenePoses {
  void p
  return { main: { ...base(v), hue: 0.75 } }
}

function custodyPose(v: View, p: number): ScenePoses {
  void p
  return { main: { ...base(v), hue: 0.35 } }
}

function tagsPose(v: View, p: number): ScenePoses {
  const { youX, aliceX, py } = tagsLayout(v)
  const send = span(p, 0.52, 0.8)
  const returnHome = easeInOutCubic(span(p, 0.86, 1))
  let nx = v.fx
  let ny = v.fy
  if (send > 0 && returnHome < 1) {
    const tt = easeInOutCubic(send)
    const ax = lerp(youX, aliceX, tt)
    const ay = py - Math.sin(tt * Math.PI) * v.r * 1.5
    nx = lerp(ax, v.fx, returnHome)
    ny = lerp(ay, v.fy, returnHome)
  } else if (send <= 0) {
    const move = easeInOutCubic(span(p, 0.4, 0.52))
    nx = lerp(v.fx, youX, move)
    ny = lerp(v.fy, py - v.r * 0.9, move)
  }
  const travelScale = send > 0 && returnHome < 1 ? 0.55 : lerp(1, 0.55, easeInOutCubic(span(p, 0.4, 0.52)))
  const r = v.r * lerp(travelScale, 1, returnHome)
  return { main: { ...base(v), x: nx, y: ny, r } }
}

function linksPose(v: View, p: number): ScenePoses {
  const { bubbleY, sendX, recvX } = linksLayout(v)
  const fold = easeInOutCubic(span(p, 0.08, 0.26))
  const travel = easeInOutCubic(span(p, 0.38, 0.62))
  const unfold = easeInOutCubic(span(p, 0.72, 0.9))
  const home = easeInOutCubic(span(p, 0.9, 1))
  let cx: number
  let cy: number
  if (travel <= 0) {
    const drop = easeInOutCubic(span(p, 0.26, 0.38))
    cx = lerp(v.fx, sendX, drop)
    cy = lerp(v.fy, bubbleY, drop)
  } else {
    cx = lerp(sendX, recvX, travel)
    cy = bubbleY - Math.sin(travel * Math.PI) * v.r * 0.9
  }
  if (unfold > 0) {
    cx = lerp(recvX, v.fx, home)
    cy = lerp(bubbleY, v.fy, home)
  }
  const flatten = clamp01(fold - unfold)
  const scale = lerp(1, 0.55, clamp01(fold * 1.2 - unfold))
  return { main: { ...base(v), x: cx, y: cy, r: v.r * lerp(scale, 1, home), flatten } }
}

function bridgePose(v: View, p: number): ScenePoses {
  const { gateX, gateY } = bridgeLayout(v)
  const main = { ...base(v), hue: 0.4 }
  const inbound = span(p, 0.3, 0.56)
  const outbound = span(p, 0.72, 0.92)
  let mini: NotePose | undefined
  if (inbound > 0 && inbound < 1) {
    const tt = easeInOutCubic(inbound)
    mini = {
      ...base(v),
      x: lerp(gateX, v.fx, tt),
      y: lerp(gateY, v.fy, tt) - Math.sin(tt * Math.PI) * v.r * 0.8,
      r: v.r * 0.42,
      alpha: 0.95,
      hue: 0.2,
    }
  } else if (outbound > 0 && outbound < 1) {
    const tt = easeInOutCubic(outbound)
    mini = {
      ...base(v),
      x: lerp(v.fx, gateX, tt),
      y: lerp(v.fy, gateY, tt) + Math.sin(tt * Math.PI) * v.r * 0.7,
      r: v.r * 0.42,
      alpha: 0.95,
      hue: 0.85,
    }
  }
  return { main, mini }
}

function trustPose(v: View, p: number): ScenePoses {
  const lift = v.mobile ? window01(p, 0.06, 0.94, 0.1) : 0
  const { lx } = trustLayout(v)
  return {
    main: {
      ...base(v),
      x: v.mobile ? lerp(v.fx, lx, lift) : v.fx,
      y: lerp(v.fy, v.h * 0.135, lift),
      r: lerp(v.r, v.r * 0.62, lift),
      hue: 0.3,
    },
  }
}

function normalPose(v: View, p: number): ScenePoses {
  const { cx, cy, scale } = normalLayout(v)
  const main = { ...base(v), x: cx, y: cy, r: v.r * 0.92 }
  let mini: NotePose | undefined
  for (let i = 0; i < NORMAL_FLIGHTS.length; i++) {
    const f = NORMAL_FLIGHTS[i]
    const fp = span(p, f.start, f.end)
    if (fp <= 0 || fp >= 1) continue
    const tt = easeInOutCubic(fp)
    // Depart/arrive at the avatar's rim, not its center.
    const x1 = cx + f.from[0] * scale
    const y1 = cy + f.from[1] * scale
    const x2 = cx + f.to[0] * scale
    const y2 = cy + f.to[1] * scale
    const len = Math.hypot(x2 - x1, y2 - y1) || 1
    const ox = ((x2 - x1) / len) * 26
    const oy = ((y2 - y1) / len) * 26
    mini = {
      ...base(v),
      x: lerp(x1 + ox, x2 - ox, tt),
      y: lerp(y1 + oy, y2 - oy, tt) - Math.sin(tt * Math.PI) * 34,
      r: 15,
      alpha: 0.9 * window01(fp, 0, 1, 0.2),
      hue: (i / 4) * 0.9,
    }
    break
  }
  return { main, mini }
}

function finalePose(v: View, p: number): ScenePoses {
  const rise = easeInOutCubic(span(p, 0, 0.2))
  const fade = 1 - span(p, 0.22, 0.5)
  return {
    main: {
      ...base(v),
      x: lerp(v.fx, v.w / 2, rise),
      y: lerp(v.fy, v.h * 0.055, rise),
      r: v.r * lerp(1, 0.38, rise),
      alpha: fade,
    },
  }
}

const POSES: ((v: View, p: number) => ScenePoses)[] = [
  heroPose,
  exposurePose,
  privacyPose,
  proofPose,
  custodyPose,
  tagsPose,
  linksPose,
  bridgePose,
  trustPose,
  normalPose,
  finalePose,
]

export function posesFor(index: number, v: View, p: number): ScenePoses {
  const fn = POSES[Math.min(index, POSES.length - 1)]
  return fn(v, p)
}

export const POSE_COUNT = POSES.length
