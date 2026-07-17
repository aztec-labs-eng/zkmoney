import {
  clamp01,
  easeInOutCubic,
  easeOutCubic,
  easeOutBack,
  lerp,
  rgba,
  span,
  window01,
} from "../engine/math"
import { rng } from "../engine/seeded"
import {
  brand,
  drawAvatar,
  drawDust,
  drawNote,
  fakeHex,
  glowDot,
  label,
  line,
  partialLine,
  type View,
} from "./draw"
import { P } from "./palette"
import {
  bridgeLayout,
  linksLayout,
  normalLayout,
  NORMAL_FLIGHTS,
  posesFor,
  tagsLayout,
  trustLayout,
  type NotePose,
} from "./poses"

/** A scene renders one chapter's DIAGRAM layer (graphs, labels, bubbles, strata)
 * as a pure function of local progress p ∈ [0,1]. The note itself is rendered by
 * the 3D stage (or by the 2D fallback in paint) from the shared pose system, so
 * every layer agrees on where the note is in both scroll directions. */
export type SceneDraw = (ctx: CanvasRenderingContext2D, v: View, p: number) => void

/* ------------------------------------------------------------------ */
/* Shared: exposure graph (built by scene 1, dissolved by scene 2)      */
/* ------------------------------------------------------------------ */

interface GraphNode {
  ang: number
  dist: number
  size: number
  text?: string
  guess?: string
  parent: number
}

function graphNodes(): GraphNode[] {
  const r = rng("exposure-graph")
  const texts: (string | undefined)[] = [
    "$1,850",
    "09:12",
    "0x8f2…c4a1",
    "$42.50",
    "Fri 23:41",
    "$260",
    "0x3bd…77e2",
    "$1,850",
    "Mon 08:55",
    "$12",
    undefined,
    "$730",
    "22:19",
    "$95",
  ]
  const guesses = ["employer?", "landlord?", "exchange", "friend?", "subscription?"]
  const nodes: GraphNode[] = []
  for (let i = 0; i < 14; i++) {
    nodes.push({
      ang: r() * Math.PI * 2,
      dist: 1.7 + r() * 2.6,
      size: 2.2 + r() * 2.6,
      text: texts[i],
      guess: i % 3 === 0 ? guesses[Math.floor(r() * guesses.length)] : undefined,
      parent: i < 5 ? -1 : Math.floor(r() * 5),
    })
  }
  return nodes
}

const GRAPH = graphNodes()

/** Label anchor hygiene: keep inside the safe inset and away from the copy zone. */
function graphLabelPos(v: View, px: number, py: number): [number, number] | null {
  const inset = v.mobile ? 58 : 44
  const x = Math.min(Math.max(px, inset), v.w - inset)
  if (v.mobile && py > v.h * 0.5) return null
  if (!v.mobile && px < v.w * 0.46 && py > v.h * 0.44) return null
  return [x, py]
}

/** build 0..1 grows the web outward; dissolve 0..1 pulls it back in and fades it. */
function drawExposureGraph(
  ctx: CanvasRenderingContext2D,
  v: View,
  build: number,
  dissolve: number,
): void {
  if (build <= 0 || dissolve >= 1) return
  const spread = Math.min(v.w, v.h) * (v.mobile ? 0.16 : 0.15)
  const pull = easeInOutCubic(dissolve)
  const positions: [number, number][] = GRAPH.map((n, i) => {
    let dist = n.dist
    const rawX = v.fx + Math.cos(n.ang) * dist * spread
    const rawY = v.fy + Math.sin(n.ang) * dist * spread * 0.82
    if (!v.mobile && rawX < v.w * 0.46 && rawY > v.h * 0.48) dist *= 0.4
    if (v.mobile && rawY > v.h * 0.52) dist *= 0.45
    if (v.mobile) dist = Math.min(dist, (v.w * 0.46) / spread)
    const px = v.fx + Math.cos(n.ang) * dist * spread
    const py = v.fy + Math.sin(n.ang) * dist * spread * 0.82
    const seen = clamp01((build - (i / GRAPH.length) * 0.7) / 0.3)
    const out = easeOutCubic(seen) * (1 - pull)
    return [lerp(v.fx, px, out), lerp(v.fy, py, out)]
  })
  GRAPH.forEach((n, i) => {
    const seen = clamp01((build - (i / GRAPH.length) * 0.7) / 0.3)
    if (seen <= 0) return
    const a = seen * (1 - pull)
    if (a <= 0.01) return
    const [px, py] = positions[i]
    const [qx, qy] = n.parent === -1 ? [v.fx, v.fy] : positions[n.parent]
    const hue = 0.25 + (i / GRAPH.length) * 0.5
    partialLine(ctx, qx, qy, px, py, seen, brand(hue), 0.30 * a, 0.9)
    glowDot(ctx, px, py, n.size * 4.2, brand(hue), 0.30 * a)
    ctx.fillStyle = rgba(P.textDim, 0.85 * a)
    ctx.beginPath()
    ctx.arc(px, py, n.size * 0.62, 0, Math.PI * 2)
    ctx.fill()
    const stagger = (i % 3) * 7
    const anchor = graphLabelPos(v, px, py - n.size * 3.4 - 4 - stagger)
    if (n.text && anchor && (!v.mobile || i % 2 === 0)) {
      label(ctx, n.text, anchor[0], anchor[1], (v.mobile ? 0.6 : 0.66) * a, v.mobile ? 10.5 : 11)
    }
    const inferred = clamp01((build - 0.78) / 0.2) * (1 - pull)
    if (n.guess && inferred > 0) {
      const ganchor = graphLabelPos(v, px, py + n.size * 3.6 + 6 + stagger)
      if (ganchor) label(ctx, n.guess, ganchor[0], ganchor[1], 0.85 * inferred * a, 11.5, P.gold, 600)
    }
  })
}

/* ------------------------------------------------------------------ */
/* Scene 0 — Money is personal                                          */
/* ------------------------------------------------------------------ */

const sceneHero: SceneDraw = (ctx, v, p) => {
  const formed = 0.62 + 0.38 * easeInOutCubic(span(p, 0.0, 0.3))
  if (formed < 1) {
    const r = rng("hero-sparks")
    for (let i = 0; i < 14; i++) {
      const a0 = r() * Math.PI * 2
      const d0 = (0.5 + r()) * Math.min(v.w, v.h) * 0.5
      const sx = v.fx + Math.cos(a0) * d0
      const sy = v.fy + Math.sin(a0) * d0
      const t = easeInOutCubic(span(p, 0.0, 0.3) * (0.6 + r() * 0.4) * (1 / (0.6 + r() * 0.4)))
      const px = lerp(sx, v.fx, t)
      const py = lerp(sy, v.fy, t)
      glowDot(ctx, px, py, 7, brand(r()), 0.5 * (1 - formed))
    }
  }
}

/* ------------------------------------------------------------------ */
/* Scene 1 — A payment tells a story                                    */
/* ------------------------------------------------------------------ */

const sceneExposure: SceneDraw = (ctx, v, p) => {
  const railA = window01(p, 0.08, 0.98, 0.12)
  if (railA > 0) {
    const y = v.fy
    // The public rail stays clear of the copy column on desktop.
    const x0 = v.mobile ? 0 : v.w * 0.46
    line(ctx, x0, y, v.w, y, P.textDim, 0.12 * railA, 1)
    const shift = p * v.w * 0.16
    for (let i = -1; i < 8; i++) {
      const bx = ((i * v.w) / 6 + shift) % (v.w + 60) - 30
      if (bx < x0) continue
      ctx.strokeStyle = rgba(P.textDim, 0.28 * railA)
      ctx.lineWidth = 1
      ctx.strokeRect(bx - 7, y - 7, 14, 14)
    }
  }
  drawExposureGraph(ctx, v, easeInOutCubic(span(p, 0.3, 0.96)), 0)
  const capA = window01(p, 0.42, 0.95, 0.1)
  const capY = v.mobile ? v.fy - v.r * 2.85 : v.fy + v.r * 2.05
  label(ctx, "public — everyone, forever", v.fx, capY, 0.8 * capA, 12.5, P.gold, 600)
}

/* ------------------------------------------------------------------ */
/* Scene 2 — Privacy is normal                                          */
/* ------------------------------------------------------------------ */

const scenePrivacy: SceneDraw = (ctx, v, p) => {
  const dissolve = span(p, 0.04, 0.6)
  drawExposureGraph(ctx, v, 1, dissolve)
  const ringP = span(p, 0.8, 1)
  if (ringP > 0) {
    const rr = v.r * (1.3 + easeOutCubic(ringP) * 1.4)
    ctx.strokeStyle = rgba(brand(0.5), 0.30 * (1 - ringP))
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.arc(v.fx, v.fy, rr, 0, Math.PI * 2)
    ctx.stroke()
  }
}

/* ------------------------------------------------------------------ */
/* Scene 3 — Proof without display                                      */
/* ------------------------------------------------------------------ */

const LATTICE_N = 9

const sceneProof: SceneDraw = (ctx, v, p) => {
  const holdA = window01(p, 0.08, 0.975, 0.09)
  const project = easeInOutCubic(span(p, 0.08, 0.42))
  const ringR = v.r * 2.15
  if (project > 0 && holdA > 0) {
    // 1) The enclosing ring sweeps open first.
    ctx.strokeStyle = rgba(brand(0.75), 0.55 * holdA)
    ctx.lineWidth = 1.3
    ctx.beginPath()
    ctx.arc(v.fx, v.fy, ringR, -Math.PI / 2, -Math.PI / 2 + project * Math.PI * 2)
    ctx.stroke()
    const pts: [number, number][] = []
    for (let i = 0; i < LATTICE_N; i++) {
      const a = -Math.PI / 2 + (i / LATTICE_N) * Math.PI * 2
      pts.push([v.fx + Math.cos(a) * ringR, v.fy + Math.sin(a) * ringR])
    }
    // 2) Only once the ring exists do the chords lace in, oldest chords fading last.
    const lace = easeInOutCubic(span(project, 0.55, 1))
    const chordHold = 1 - easeInOutCubic(span(p, 0.84, 0.96))
    if (lace > 0 && chordHold > 0) {
      for (let i = 0; i < LATTICE_N; i++) {
        const seg = clamp01(lace * LATTICE_N - i)
        if (seg <= 0) continue
        const [x1, y1] = pts[i]
        const [x2, y2] = pts[(i + 3) % LATTICE_N]
        partialLine(ctx, x1, y1, x2, y2, seg, brand(0.6), 0.22 * holdA * chordHold, 0.8)
        const [x3, y3] = pts[(i + 4) % LATTICE_N]
        partialLine(ctx, x1, y1, x3, y3, seg, brand(0.85), 0.14 * holdA * chordHold, 0.8)
        partialLine(ctx, v.fx, v.fy, x1, y1, seg, brand(0.5), 0.10 * holdA * chordHold, 0.7)
      }
    }
    // 3) Verification sweep + persistent green confirmations.
    const verify = span(p, 0.52, 0.82)
    if (verify > 0) {
      const sweep = easeInOutCubic(verify) * Math.PI * 2
      ctx.strokeStyle = rgba(P.green, 0.8 * holdA)
      ctx.lineWidth = 2.2
      ctx.beginPath()
      ctx.arc(v.fx, v.fy, ringR, -Math.PI / 2 + sweep - 0.5, -Math.PI / 2 + sweep)
      ctx.stroke()
      for (let i = 0; i < LATTICE_N; i++) {
        const nodeAng = (i / LATTICE_N) * Math.PI * 2
        if (sweep > nodeAng + 0.15) {
          const [x1, y1] = pts[i]
          glowDot(ctx, x1, y1, 9, P.green, 0.5 * holdA)
          ctx.fillStyle = rgba(P.green, 0.95 * holdA)
          ctx.beginPath()
          ctx.arc(x1, y1, 2.1, 0, Math.PI * 2)
          ctx.fill()
        }
      }
      // The thesis line holds until the chapter is nearly over.
      const capA = clamp01(span(p, 0.6, 0.72)) * holdA
      label(ctx, "valid — verified by anyone", v.fx, v.fy + ringR + 22, 0.85 * capA, 12.5, P.green, 600)
    }
    const labelA = span(project, 0.55, 0.8) * holdA
    label(ctx, "the proof", v.fx, v.fy - ringR - 16, 0.7 * labelA, 12, P.textDim, 600)
  }
}

/* ------------------------------------------------------------------ */
/* Scene 4 — Yours means yours                                          */
/* ------------------------------------------------------------------ */

const sceneCustody: SceneDraw = (ctx, v, p) => {
  const holdA = window01(p, 0.06, 0.94, 0.1)
  const phone = easeInOutCubic(span(p, 0.3, 0.58)) * holdA
  if (phone > 0) {
    const pw = v.r * (v.mobile ? 2.75 : 3.1)
    const ph = pw * (v.mobile ? 1.8 : 1.95)
    ctx.strokeStyle = rgba(P.textDim, 0.30 * phone)
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.roundRect(v.fx - pw / 2, v.fy - ph * 0.56, pw, ph, 26)
    ctx.stroke()
    line(ctx, v.fx - 14, v.fy - ph * 0.56 + 14, v.fx + 14, v.fy - ph * 0.56 + 14, P.textDim, 0.3 * phone, 2)
    label(ctx, "your keys stay with you", v.fx, v.fy + ph * 0.56 - 18, 0.8 * phone, 12, P.textDim, 600)
  }
  const orbit = easeInOutCubic(span(p, 0.08, 0.42))
  if (orbit > 0 && holdA > 0) {
    const rr = v.r * 1.62
    ctx.strokeStyle = rgba(brand(0.35), 0.5 * orbit * holdA)
    ctx.lineWidth = 1.2
    ctx.setLineDash([5, 7])
    ctx.beginPath()
    ctx.arc(v.fx, v.fy, rr, 0, Math.PI * 2)
    ctx.stroke()
    ctx.setLineDash([])
    const travel = easeOutBack(span(p, 0.2, 0.52))
    const a = Math.PI * 0.75 - travel * Math.PI * 1.25
    const kx = v.fx + Math.cos(a) * rr
    const ky = v.fy + Math.sin(a) * rr
    glowDot(ctx, kx, ky, 14, P.gold, 0.5 * orbit * holdA)
    ctx.fillStyle = rgba(P.gold, 0.95 * orbit * holdA)
    ctx.beginPath()
    ctx.arc(kx, ky, 3.4, 0, Math.PI * 2)
    ctx.fill()
    const locked = span(p, 0.5, 0.6)
    label(ctx, "your passkey", kx, ky - 16, 0.9 * locked * holdA, 12, P.gold, 600)
  }
}

/* ------------------------------------------------------------------ */
/* Scene 5 — Send to a person, not a string                             */
/* ------------------------------------------------------------------ */

const ADDR = "0x" + fakeHex("tag-addr", 40)

const sceneTags: SceneDraw = (ctx, v, p) => {
  const holdA = window01(p, 0.04, 0.96, 0.08)
  const { youX, aliceX, py } = tagsLayout(v)

  const addrIn = easeInOutCubic(span(p, 0.04, 0.2))
  const collapse = easeInOutCubic(span(p, 0.26, 0.46))
  if (addrIn > 0 && collapse < 1 && holdA > 0) {
    const shown = v.mobile ? 22 : 34
    const step = Math.min((v.w * 0.78) / shown, 13)
    const totalW = step * shown
    for (let i = 0; i < shown; i++) {
      const ch = ADDR[i % ADDR.length]
      const cx0 = v.fx - totalW / 2 + i * step
      const cy0 = v.fy - v.r * 2.5
      const t = clamp01(collapse * 1.6 - (i / shown) * 0.6)
      const cx = lerp(cx0, aliceX, easeInOutCubic(t))
      const cy = lerp(cy0, py, easeInOutCubic(t))
      const a = addrIn * (1 - t) * holdA
      label(ctx, ch, cx, cy, 0.8 * a, 15, P.textDim, 500)
    }
    label(ctx, "an address is not a person", v.fx, v.fy - v.r * 2.5 - 22, 0.75 * addrIn * (1 - collapse) * holdA, 12, P.textDim, 600)
  }

  const people = easeInOutCubic(span(p, 0.34, 0.5)) * holdA
  drawAvatar(ctx, youX, py, 21, "Y", "you", people, [0.05, 0.5])
  drawAvatar(ctx, aliceX, py, 21, "A", "alice.zk.money", people, [0.55, 1])

  // The masked amount rides with the traveling note (pose-driven).
  const send = span(p, 0.52, 0.8)
  if (send > 0.05 && send < 1) {
    const pose = posesFor(5, v, p).main
    label(ctx, "$ ●●●", pose.x, pose.y - pose.r - 14, 0.9 * window01(send, 0.05, 0.95, 0.15) * holdA, 13, P.text, 700)
  }
  const arrive = window01(p, 0.78, 0.92, 0.05)
  if (arrive > 0) glowDot(ctx, aliceX, py, 40, P.green, 0.35 * arrive)
  const obs = window01(p, 0.55, 0.9, 0.1) * holdA
  label(ctx, "observers see nothing to read", v.mobile ? v.w * 0.5 : v.fx, py + (v.mobile ? 72 : 48), 0.7 * obs, 12, P.textDim, 500)
}

/* ------------------------------------------------------------------ */
/* Scene 6 — Money by link                                              */
/* ------------------------------------------------------------------ */

const sceneLinks: SceneDraw = (ctx, v, p) => {
  const holdA = window01(p, 0.04, 0.96, 0.08)
  const { bubbleY, sendX, recvX, bw, bh } = linksLayout(v)
  const pose = posesFor(6, v, p).main

  const bubbles = easeInOutCubic(span(p, 0.16, 0.32)) * holdA
  if (bubbles > 0) {
    ctx.strokeStyle = rgba(P.textDim, 0.35 * bubbles)
    ctx.fillStyle = rgba(P.text, 0.04 * bubbles)
    ctx.lineWidth = 1.1
    ctx.beginPath()
    ctx.roundRect(sendX - bw / 2, bubbleY - bh / 2, bw, bh, [16, 16, 4, 16])
    ctx.fill()
    ctx.stroke()
    // Skeleton chat lines so the bubble reads as a message, not an empty box.
    line(ctx, sendX - bw / 2 + 14, bubbleY - 7, sendX - bw / 2 + 14 + bw * 0.52, bubbleY - 7, P.text, 0.14 * bubbles, 3)
    line(ctx, sendX - bw / 2 + 14, bubbleY + 4, sendX - bw / 2 + 14 + bw * 0.3, bubbleY + 4, P.text, 0.10 * bubbles, 3)
    const path = window01(p, 0.36, 0.72, 0.08) * holdA
    if (path > 0) {
      ctx.setLineDash([2, 7])
      line(ctx, sendX + bw / 2 + 8, bubbleY, recvX - bw / 2 - 8, bubbleY, P.textDim, 0.3 * path, 1)
      ctx.setLineDash([])
    }
    const recvA = easeInOutCubic(span(p, 0.5, 0.62)) * holdA
    if (recvA > 0) {
      ctx.strokeStyle = rgba(P.textDim, 0.35 * recvA)
      ctx.fillStyle = rgba(P.text, 0.04 * recvA)
      ctx.beginPath()
      ctx.roundRect(recvX - bw / 2, bubbleY - bh / 2, bw, bh, [16, 16, 16, 4])
      ctx.fill()
      ctx.stroke()
    }
    label(ctx, "paylink.zk.money/claim#•••", sendX, bubbleY + bh / 2 + (v.mobile ? 13 : 16), 0.7 * bubbles, v.mobile ? 10 : 11, P.textDim, 500)
    const ticks = span(p, 0.48, 0.56)
    if (ticks > 0) {
      label(ctx, "✓✓ delivered", sendX + bw / 2 - 4, bubbleY - bh / 2 - 10, 0.9 * ticks * holdA, 11.5, P.green, 600, "right")
    }
  }

  // Capsule shell around the folded note.
  const capsule = pose.flatten
  if (capsule > 0.02 && holdA > 0) {
    const cw = lerp(v.r * 1.6, 76, capsule)
    const chh = lerp(v.r * 1.6, 26, capsule)
    const grad = ctx.createLinearGradient(pose.x - cw / 2, pose.y, pose.x + cw / 2, pose.y)
    grad.addColorStop(0, rgba(P.purple, 0.9 * holdA * capsule))
    grad.addColorStop(1, rgba(P.blue, 0.9 * holdA * capsule))
    ctx.strokeStyle = grad
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.roundRect(pose.x - cw / 2, pose.y - chh / 2, cw, chh, chh / 2)
    ctx.stroke()
    glowDot(ctx, pose.x, pose.y, 30, brand(0.5), 0.3 * holdA * capsule)
    const timer = window01(p, 0.3, 0.7, 0.08)
    if (timer > 0) {
      const remaining = 1 - 0.4 * span(p, 0.3, 0.7)
      line(ctx, pose.x - cw / 2, pose.y - chh / 2 - 7, pose.x - cw / 2 + cw * remaining, pose.y - chh / 2 - 7, P.gold, 0.55 * timer * holdA, 2)
      label(ctx, "expires — then you reclaim", pose.x, pose.y - chh / 2 - 19, 0.6 * timer * holdA, 10.5, P.gold, 500)
    }
  }
  const claimA = window01(p, 0.74, 0.92, 0.08) * holdA
  label(ctx, "claimed in the app", recvX, bubbleY + bh / 2 + (v.mobile ? 13 : 16), 0.75 * claimA, v.mobile ? 10 : 11, P.textDim, 500)
}

/* ------------------------------------------------------------------ */
/* Scene 7 — Step in from Ethereum                                      */
/* ------------------------------------------------------------------ */

const DEPOSIT_ADDR = "0x" + fakeHex("one-time-addr", 8) + "…" + fakeHex("one-time-addr-b", 4)

const sceneBridge: SceneDraw = (ctx, v, p) => {
  const holdA = window01(p, 0.04, 0.96, 0.08)
  const { gateX, gateY } = bridgeLayout(v)

  // Ethereum gate: twin pillars + diamond, sized to own its side of the frame.
  const gate = easeInOutCubic(span(p, 0.05, 0.24)) * holdA
  const gh = v.r * (v.mobile ? 2.2 : 2.9)
  if (gate > 0) {
    const gw = v.mobile ? 20 : 28
    line(ctx, gateX - gw, gateY - gh / 2, gateX - gw, gateY - gh / 2 + gh * gate, P.textDim, 0.4 * gate, 1.4)
    line(ctx, gateX + gw, gateY + gh / 2, gateX + gw, gateY + gh / 2 - gh * gate, P.textDim, 0.4 * gate, 1.4)
    const dr = v.mobile ? 11 : 14
    ctx.strokeStyle = rgba(P.textDim, 0.75 * gate)
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.moveTo(gateX, gateY - gh / 2 - 24 - dr)
    ctx.lineTo(gateX + dr * 0.72, gateY - gh / 2 - 24)
    ctx.lineTo(gateX, gateY - gh / 2 - 24 + dr)
    ctx.lineTo(gateX - dr * 0.72, gateY - gh / 2 - 24)
    ctx.closePath()
    ctx.stroke()
    label(ctx, "Ethereum", gateX, gateY + gh / 2 + 22, 0.8 * gate, 12, P.textDim, 600)
  }

  // Dotted travel path between the note and the gate while anything is in transit.
  const transit = Math.max(window01(p, 0.28, 0.58, 0.06), window01(p, 0.7, 0.94, 0.06)) * holdA
  if (transit > 0) {
    ctx.setLineDash([2, 8])
    line(ctx, v.fx + (gateX > v.fx ? v.r * 1.3 : -v.r * 1.3), v.fy, gateX + (gateX > v.fx ? -46 : 46), gateY, P.textDim, 0.22 * transit, 1)
    ctx.setLineDash([])
  }

  // The fresh one-time address: a calm crossfade + slide, then it burns out.
  const addrIn = window01(p, 0.14, 0.6, 0.1) * holdA
  const burn = easeInOutCubic(span(p, 0.56, 0.7))
  if (addrIn > 0) {
    const ay = gateY - gh / 2 - 52 - burn * 18
    label(ctx, DEPOSIT_ADDR, gateX, ay, addrIn * (1 - burn), 13, P.gold, 600)
    label(ctx, "fresh one-time address", gateX, ay - 18, addrIn * (1 - burn) * 0.85, v.mobile ? 10 : 11, P.textDim, 500)
  }
  const usedA = window01(p, 0.66, 0.88, 0.07) * holdA
  label(ctx, "used once. never again.", gateX, gateY - gh / 2 - 52, usedA, 11.5, P.textDim, 600)

  const merge = window01(p, 0.54, 0.66, 0.05)
  if (merge > 0) glowDot(ctx, v.fx, v.fy, v.r * 1.7, P.green, 0.22 * merge)

  const outbound = span(p, 0.72, 0.92)
  if (outbound > 0.1 && outbound < 1) {
    const pose = posesFor(7, v, p).mini
    if (pose) label(ctx, "withdraw", pose.x, pose.y + 24, 0.7 * window01(outbound, 0.1, 0.9, 0.2) * holdA, 11, P.textDim, 500)
  }
}

/* ------------------------------------------------------------------ */
/* Scene 8 — Services can't take your money                             */
/* ------------------------------------------------------------------ */

const LAYERS = [
  "you + your keys",
  "the zk.money app",
  "operated services",
  "oxide — independent verification",
  "aztec → ethereum settlement",
]

const sceneTrust: SceneDraw = (ctx, v, p) => {
  const holdA = window01(p, 0.04, 0.95, 0.08)
  const { baseY, gapY, spanW, lx } = trustLayout(v)
  const pose = posesFor(8, v, p).main

  for (let i = 0; i < LAYERS.length; i++) {
    const a = easeInOutCubic(span(p, 0.05 + i * 0.055, 0.2 + i * 0.055)) * holdA
    if (a <= 0) continue
    const y = baseY + i * gapY
    const isOxide = i === 3
    const c = isOxide ? brand(0.8) : P.textDim
    line(ctx, lx - spanW / 2, y, lx + spanW / 2, y, c, (isOxide ? 0.5 : 0.30) * a, isOxide ? 1.6 : 1.1)
    label(ctx, LAYERS[i], lx - spanW / 2, y - 11, 0.8 * a, v.mobile ? 10 : 11.5, isOxide ? P.blueSoft : P.textDim, 600, "left")
    if (isOxide) {
      const verify = window01(p, 0.66, 0.9, 0.08) * holdA
      if (verify > 0) {
        for (let k = 0; k < 3; k++) {
          const tx = lx - spanW / 4 + k * (spanW / 4)
          glowDot(ctx, tx, y, 9, P.green, 0.5 * verify)
          ctx.fillStyle = rgba(P.green, 0.95 * verify)
          ctx.beginPath()
          ctx.arc(tx, y, 2, 0, Math.PI * 2)
          ctx.fill()
        }
        label(ctx, "re-checked, co-signed", lx + spanW / 2, y - 11, 0.85 * verify, v.mobile ? 10 : 11, P.green, 600, "right")
      }
    }
  }

  const tether = easeInOutCubic(span(p, 0.12, 0.3)) * holdA
  if (tether > 0) {
    line(ctx, lx - spanW / 2 + 8, baseY, pose.x, pose.y + pose.r, brand(0.2), 0.5 * tether, 1.6)
    glowDot(ctx, lx - spanW / 2 + 8, baseY, 10, P.gold, 0.5 * tether)
  }

  const grasp = span(p, 0.4, 0.52)
  const deflect = span(p, 0.52, 0.6)
  if (grasp > 0 && holdA > 0) {
    const gy = baseY + 2 * gapY
    const reach = easeInOutCubic(grasp) * (1 - easeInOutCubic(deflect))
    const gx = lerp(lx + spanW / 3, pose.x, reach * 0.8)
    const gyy = lerp(gy, pose.y + pose.r * 0.7, reach * 0.8)
    partialLine(ctx, lx + spanW / 3, gy, gx, gyy, 1, P.pink, 0.55 * (1 - deflect) * holdA, 1.6)
    if (deflect > 0 && deflect < 1) {
      const r = rng("deflect")
      for (let i = 0; i < 6; i++) {
        const a = r() * Math.PI * 2
        const d = easeOutCubic(deflect) * (14 + r() * 22)
        glowDot(ctx, pose.x + Math.cos(a) * (pose.r + d), pose.y + Math.sin(a) * (pose.r * 0.7 + d), 6, P.pink, 0.5 * (1 - deflect))
      }
    }
    const denied = window01(p, 0.54, 0.72, 0.06) * holdA
    label(ctx, "cannot move your funds", pose.x, pose.y - pose.r * 1.7, 0.9 * denied, 12.5, P.pink, 600)
  }
  const delay = window01(p, 0.6, 0.78, 0.07) * holdA
  if (delay > 0) {
    label(ctx, "they can delay…", lx + spanW / 3, baseY + 2 * gapY + 15, 0.8 * delay, v.mobile ? 10 : 11, P.gold, 500)
  }
}

/* ------------------------------------------------------------------ */
/* Scene 9 — Private money that feels normal                            */
/* ------------------------------------------------------------------ */

const FRIENDS: { dx: number; dy: number; init: string; tag: string; hues: [number, number] }[] = [
  { dx: -0.3, dy: -0.16, init: "B", tag: "bob", hues: [0.1, 0.6] },
  { dx: 0.3, dy: -0.2, init: "M", tag: "maya", hues: [0.5, 0.95] },
  { dx: -0.24, dy: 0.22, init: "S", tag: "sam", hues: [0.3, 0.8] },
  { dx: 0.27, dy: 0.2, init: "J", tag: "jo", hues: [0.0, 0.45] },
]

const sceneNormal: SceneDraw = (ctx, v, p) => {
  const holdA = window01(p, 0.05, 0.97, 0.08)
  const { cx, cy, scale } = normalLayout(v)

  FRIENDS.forEach((f, i) => {
    const a = easeInOutCubic(span(p, 0.05 + i * 0.04, 0.14 + i * 0.04)) * holdA
    drawAvatar(ctx, cx + f.dx * scale, cy + f.dy * scale, 17, f.init, f.tag, a * 0.95, f.hues)
  })

  // Faint arc trails under the pose-driven mini-note flights.
  NORMAL_FLIGHTS.forEach((f, i) => {
    const fp = span(p, f.start, f.end)
    if (fp <= 0 || fp >= 1) return
    const trail = window01(fp, 0, 1, 0.25) * holdA
    ctx.setLineDash([1, 6])
    line(ctx, cx + f.from[0] * scale, cy + f.from[1] * scale, cx + f.to[0] * scale, cy + f.to[1] * scale, brand((i / 4) * 0.9), 0.16 * trail, 1)
    ctx.setLineDash([])
  })

  // The machinery recedes: a single faint echo of the proof ring.
  const echo = 0.12 * holdA * (1 - span(p, 0.75, 1))
  if (echo > 0.005) {
    ctx.strokeStyle = rgba(brand(0.7), echo)
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.arc(cx, cy, v.r * 2.15, 0, Math.PI * 2)
    ctx.stroke()
  }
}

/* ------------------------------------------------------------------ */
/* Scene 10 — Finale                                                    */
/* ------------------------------------------------------------------ */

const sceneFinale: SceneDraw = (ctx, v, p) => {
  const rise = easeInOutCubic(span(p, 0, 0.2))
  glowDot(ctx, v.w / 2, v.h * 0.02, v.w * 0.5, brand(0.35), 0.05 + 0.05 * rise)
}

export const SCENES: SceneDraw[] = [
  sceneHero,
  sceneExposure,
  scenePrivacy,
  sceneProof,
  sceneCustody,
  sceneTags,
  sceneLinks,
  sceneBridge,
  sceneTrust,
  sceneNormal,
  sceneFinale,
]

function drawPoseHalo(ctx: CanvasRenderingContext2D, pose: NotePose): void {
  const a = pose.alpha * pose.formed * (1 - pose.flatten)
  if (a <= 0.01) return
  glowDot(ctx, pose.x, pose.y, pose.r * 3.1, brand(pose.hue), 0.10 * a)
  glowDot(ctx, pose.x, pose.y, pose.r * 1.5, brand(1 - pose.hue), 0.10 * a)
}

function drawPoseNote(ctx: CanvasRenderingContext2D, pose: NotePose, t: number): void {
  const alpha = pose.alpha * clamp01(1 - pose.flatten * 1.35)
  if (alpha <= 0.02) return
  drawNote(ctx, {
    x: pose.x,
    y: pose.y,
    r: pose.r,
    t,
    open: pose.open,
    alpha,
    formed: pose.formed,
    hue: pose.hue,
  })
}

/** Master painter. In overlay mode (the 3D stage is alive underneath) it draws
 * only halos + diagrams on a transparent canvas; in full mode (WebGL missing) it
 * also paints the backdrop, dust, and the notes themselves. */
export function paint(
  ctx: CanvasRenderingContext2D,
  v: View,
  index: number,
  local: number,
  global: number,
  full: boolean,
): void {
  ctx.clearRect(0, 0, v.w, v.h)
  if (full) {
    const lift = 0.35 + 0.65 * Math.sin(Math.min(global / SCENES.length, 1) * Math.PI)
    const g = ctx.createLinearGradient(0, v.h, 0, 0)
    g.addColorStop(0, rgba(P.ink, 1))
    g.addColorStop(0.55, rgba({ r: 13, g: 11, b: 23 }, lift * 0.75))
    g.addColorStop(1, rgba(P.indigo, lift * 0.4))
    ctx.fillStyle = g
    ctx.fillRect(0, 0, v.w, v.h)
    glowDot(ctx, v.w * 0.85, v.h * 1.05, v.w * 0.6, P.purple, 0.05 * lift)
    glowDot(ctx, v.w * 0.1, -v.h * 0.1, v.w * 0.5, P.blue, 0.04 * lift)
    drawDust(ctx, v, global, 1)
  }
  const poses = posesFor(index, v, local)
  drawPoseHalo(ctx, poses.main)
  if (poses.mini) drawPoseHalo(ctx, poses.mini)
  const scene = SCENES[Math.min(index, SCENES.length - 1)]
  scene(ctx, v, local)
  if (full) {
    drawPoseNote(ctx, poses.main, v.t)
    if (poses.mini) drawPoseNote(ctx, poses.mini, v.t)
  }
}
