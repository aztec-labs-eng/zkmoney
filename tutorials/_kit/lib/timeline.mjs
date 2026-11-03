/**
 * The edit: beats.json timings + spec.js intent → a flat list of render
 * segments. Pure and synchronous so the mapping is reviewable and testable.
 *
 * Capture semantics: a beat marks a moment on the recording clock. Beat i's
 * segment is the frames between beat i and beat i+1 — the state the beat
 * names plus whatever actions run until the next marker. The last beat's
 * segment runs to the recording's end.
 *
 * spec.js shape:
 *   export default {
 *     title: { text, sub?, dur? },          // opening card
 *     outro: { text, sub?, dur? },          // closing card
 *     poster: "<beatId>",                    // poster frame source
 *     defaultZoom: 1.0,                      // zoom for beats without one
 *     noZoom: ["beatId", ...],               // force zoom 1 for these beats
 *     noZoomFrom: "beatId",                  // ... and everything after it
 *     beats: {
 *       "beatId": {
 *         caption: "Tap Deposit",            // one short line
 *         capPos: "bottom" | "top",          // default "bottom"
 *         hold: 1.2,                         // freeze tail seconds
 *         dur: 2.4,                          // explicit output seconds
 *         speed: 8,                          // divide segment duration
 *         badge: "Sped up",                  // top-right pill
 *         zoom: 1.2, focus: {x,y}|"click",   // static crop, CSS px anchor
 *         cursor: false,                     // suppress click pulses
 *         skip: true,                        // drop the segment entirely
 *         kind: "still",                     // single beat PNG, `dur` long
 *       },
 *     },
 *   }
 */

export const MIN_CAPTION_SECONDS = 2.6
export const OUT = { w: 3840, h: 2160 }
export const FPS = 60

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

export function buildTimeline({ frames, beats, events, spec }) {
  const end = frames.endedAt
  const zoomFromIdx = spec.noZoomFrom ? beats.findIndex((b) => b.id === spec.noZoomFrom) : -1
  const noZoom = new Set(spec.noZoom ?? [])
  const segments = []
  const cursorPulses = []
  const keystrokes = []
  let outT = 0

  const resolveZoom = (beat, i) => {
    const s = spec.beats?.[beat.id] ?? {}
    if (s.zoom === false || noZoom.has(beat.id) || (zoomFromIdx >= 0 && i >= zoomFromIdx)) return 1
    if (typeof s.zoom === "number") return clamp(s.zoom, 1, 1.3)
    return clamp(spec.defaultZoom ?? 1, 1, 1.3)
  }

  const resolveFocus = (beat, segEvents) => {
    const s = spec.beats?.[beat.id] ?? {}
    if (s.focus === "center") return { x: spec.viewport?.width / 2 ?? 960, y: 540 }
    if (s.focus && typeof s.focus.x === "number") return s.focus
    const firstClick = segEvents.find((e) => e.type === "click")
    return firstClick ? { x: firstClick.x, y: firstClick.y } : null
  }

  if (spec.title) {
    const dur = spec.title.dur ?? 2.6
    segments.push({ kind: "card", card: "title", dur, fade: true, outStart: outT, outEnd: outT + dur })
    outT += dur
  }

  for (const [i, beat] of beats.entries()) {
    const s = spec.beats?.[beat.id] ?? {}
    const srcStart = beat.at
    const srcEnd = beats[i + 1]?.at ?? end
    const segEvents = events.filter((e) => e.at >= srcStart && e.at < srcEnd)
    const speed = s.speed && s.speed > 1 ? s.speed : 1
    const segOutStart = outT

    if (s.skip) continue
    if (!s.hideCursor && s.cursor !== false) {
      for (const e of segEvents) {
        // Clicks only — a `type` step already emits a click at its field, and
        // a second pulse over the same spot reads as a doubled ring.
        if (e.type !== "click" || !Number.isFinite(e.x)) continue
        cursorPulses.push({ at: segOutStart + (e.at - srcStart) / speed, x: e.x, y: e.y, seg: segments.length })
      }
    }
    for (const e of segEvents) {
      if (e.type !== "type") continue
      for (const k of e.keys ?? []) {
        keystrokes.push(segOutStart + (k - srcStart) / speed)
      }
    }

    const zoom = resolveZoom(beat, i)
    const seg = {
      kind: s.kind === "still" ? "still" : "frames",
      beat: beat.id,
      caption: s.caption ?? null,
      capPos: s.capPos ?? "bottom",
      badge: s.badge ?? null,
      zoom,
      focus: resolveFocus(beat, segEvents),
      items: [],
      events: segEvents,
      outStart: segOutStart,
    }

    if (s.kind === "still") {
      // One frame, `dur` long — for dropped-in text or any state the
      // recording shouldn't linger on.
      seg.items = [{ file: beat.frame, dur: s.dur ?? s.hold ?? 2 }]
      seg.dur = s.dur ?? s.hold ?? 2
    } else {
      // A nav event means the page unloaded: cut the segment at that frame so
      // loading/black screens never reach the video.
      const navAt = segEvents.find((e) => e.type === "nav")?.at ?? srcEnd
      const segFrames = frames.frames.filter((f) => f.at >= srcStart && f.at < navAt)
      const items = segFrames.map((f, j) => {
        const next = segFrames[j + 1]?.at ?? navAt
        return { file: f.file, dur: Math.max(1 / 120, (next - f.at) / speed) }
      })
      if (!items.length && beat.frame) items.push({ file: beat.frame, dur: 0.2 })
      let dur = items.reduce((t, f) => t + f.dur, 0)
      // Explicit dur wins: pad with a freeze of the last frame, or let it
      // stand if the content is already longer.
      const target = Math.max(s.dur ?? 0, dur + (s.hold ?? 0))
      if (target > dur) {
        items.push({ file: items.at(-1).file, dur: target - dur, hold: true })
        dur = target
      }
      // A caption always gets its reading time.
      if (seg.caption && dur < MIN_CAPTION_SECONDS) {
        items.push({ file: items.at(-1).file, dur: MIN_CAPTION_SECONDS - dur, hold: true })
        dur = MIN_CAPTION_SECONDS
      }
      seg.items = items
      seg.dur = dur
    }
    outT += seg.dur
    seg.outEnd = outT
    segments.push(seg)
  }

  if (spec.outro) {
    const dur = spec.outro.dur ?? 3.0
    segments.push({ kind: "card", card: "outro", dur, fade: true, outStart: outT, outEnd: outT + dur })
    outT += dur
  }

  const captionPops = segments.filter((s) => s.caption).map((s) => s.outStart)
  return { segments, cursorPulses, keystrokes, captionPops, duration: outT }
}
