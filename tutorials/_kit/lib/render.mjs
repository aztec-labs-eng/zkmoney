import { mkdir, readFile, writeFile, stat } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import { buildTimeline, OUT, FPS } from "./timeline.mjs"
import { renderVisuals } from "./cards.mjs"
import { buildAudio } from "./audio.mjs"
import { makeCoins, firstImpacts, renderCoinLayer } from "./coins.mjs"
import { ffmpeg, ffprobe, h264Args, requireVideoTools } from "./ffmpeg.mjs"

const fmt = (s) => s.toFixed(6)
const quote = (p) => `'${p.replaceAll("'", "'\\''")}'`

/**
 * Renders a tutorial folder into <name>.mp4 (3840x2160 60fps H.264 + AAC),
 * preview-1080p.mp4 and poster.png. Expects:
 *   <dir>/spec.js             — the edit spec (see timeline.mjs)
 *   <dir>/shots/beats.json    — from capture.mjs
 *   <dir>/.frames/            — raw frames + frames.json, from capture.mjs
 */
export async function buildTutorial(dir, variant = null) {
  await requireVideoTools()
  const suffix = variant ? `-${variant}` : ""
  const base = (await import(pathToFileURL(path.join(dir, "spec.js")))).default
  // spec.variants.<variant>.beats layers per-beat overrides (e.g. capPos) onto the shared spec.
  const override = (variant && base.variants?.[variant]) || {}
  const spec = {
    ...base,
    ...override,
    beats: Object.fromEntries(
      Object.entries(base.beats ?? {}).map(([id, b]) => [id, { ...b, ...(override.beats?.[id] ?? {}) }]),
    ),
  }
  const beatsData = JSON.parse(await readFile(path.join(dir, `shots${suffix}`, "beats.json"), "utf8"))
  const framesDir = path.join(dir, `.frames${suffix}`)
  const frames = JSON.parse(await readFile(path.join(framesDir, "frames.json"), "utf8"))
  const viewport = frames.viewport ?? beatsData.viewport

  // Measure the frames rather than trust: the source pixel ratio drives zoom
  // maths, and the output size follows the capture — 3840x2160 for desktop
  // (DSF 2), 1170x2532 portrait for mobile (390x844 css, DSF 3).
  const first = await ffprobe(path.join(framesDir, frames.frames[0].file), "stream=width,height")
  const srcW = first.streams?.[0]?.width ?? OUT.w
  const srcH = first.streams?.[0]?.height ?? OUT.h
  const ratio = srcW / viewport.width // device px per css px
  const out = { w: srcW - (srcW % 2), h: srcH - (srcH % 2) }
  const portrait = out.h > out.w
  const needsScale = srcW !== out.w || srcH !== out.h
  // cards.mjs renders the ring at 96 css px on a half-res canvas — the PNG
  // edge in output px is therefore 96 * out.w / 3840 * 2.
  const RING_PX = Math.round((96 * (out.w / 3840)) * 2)

  const timeline = buildTimeline({
    frames,
    beats: beatsData.beats,
    events: beatsData.events,
    spec: { ...spec, viewport },
  })

  const workDir = path.join(framesDir, "build")
  await mkdir(workDir, { recursive: true })

  // ---- overlays: cards, captions, badges, cursor ring ----------------------
  const jobs = []
  if (spec.title) {
    jobs.push({ name: "card-title", type: "card", card: "title", text: spec.title.text, sub: spec.title.sub })
  }
  if (spec.outro) {
    jobs.push({ name: "card-outro", type: "card", card: "outro", text: spec.outro.text, sub: spec.outro.sub })
  }
  jobs.push({ name: "ring", type: "ring" })
  const segmentCaption = new Map()
  const segmentBadge = new Map()
  timeline.segments.forEach((seg, i) => {
    if (seg.caption) {
      jobs.push({ name: `cap-${i}`, type: "caption", text: seg.caption, pos: seg.capPos })
      segmentCaption.set(i, `cap-${i}`)
    }
    if (seg.badge) {
      jobs.push({ name: `badge-${i}`, type: "badge", text: seg.badge })
      segmentBadge.set(i, `badge-${i}`)
    }
  })
  await renderVisuals(workDir, jobs, { w: out.w, h: out.h })
  const png = (name) => path.join(workDir, `${name}.png`)

  // Optional animated coin rain + pile over the outro card (spec.outro.coins).
  const outroIdx = timeline.segments.findIndex((s) => s.kind === "card" && s.card === "outro")
  const outroSeg = outroIdx >= 0 ? timeline.segments[outroIdx] : null
  let coinDir = null
  let coinClinks = []
  if (outroSeg && spec.outro.coins) {
    const coins = makeCoins(
      portrait
        ? { w: out.w, h: out.h, count: 8, t0: 0.35, step: 0.15, sizeMin: 70, sizeSpan: 80, floor: out.h - 70, floorJit: 70 }
        : { w: out.w, h: out.h, count: 10, t0: 0.35, step: 0.13, sizeMin: 140, sizeSpan: 180, floor: out.h - 100, floorJit: 110 },
    )
    coinDir = path.join(workDir, "coins")
    coinClinks = firstImpacts(coins, outroSeg.dur).map((t) => outroSeg.outStart + t)
    coinClinks.push(outroSeg.outStart + 1.75) // pile landing
    await renderCoinLayer(coinDir, {
      w: out.w,
      h: out.h,
      dur: outroSeg.dur,
      fps: FPS,
      coins,
      pileT: 1.6,
    })
  }

  // ---- per-segment encode ---------------------------------------------------
  const segFiles = []
  for (const [i, seg] of timeline.segments.entries()) {
    const segFile = path.join(workDir, `seg-${String(i).padStart(3, "0")}.mp4`)
    segFiles.push(segFile)

    // Input 0: a concat list either way — frame runs keep per-frame
    // durations, stills and cards are a single repeated entry.
    const listFile = path.join(workDir, `seg-${i}.txt`)
    const items =
      seg.kind === "frames"
        ? seg.items.map((f) => ({ src: path.join(framesDir, f.file), dur: f.dur }))
        : [
            {
              src: seg.kind === "card" ? png(`card-${seg.card}`) : path.join(framesDir, seg.items[0].file),
              dur: seg.dur,
            },
          ]
    const last = items.at(-1)
    // The concat demuxer needs a sentinel `file` line to honour the last
    // duration — but the sentinel inherits that duration too, so it plays the
    // tail frame twice. Writing the last duration halved means the real entry
    // plus the sentinel add up to exactly `dur`.
    await writeFile(
      listFile,
      `${items
        .slice(0, -1)
        .map((it) => `file ${quote(it.src)}\nduration ${fmt(it.dur)}`)
        .join("\n")}\nfile ${quote(last.src)}\nduration ${fmt(last.dur / 2)}\nfile ${quote(last.src)}\n`,
    )
    const args = ["-f", "concat", "-safe", "0", "-i", listFile]
    let inputIndex = 0
    const capIdx = segmentCaption.has(i) ? ++inputIndex : null
    const badgeIdx = segmentBadge.has(i) ? ++inputIndex : null
    const pulses = timeline.cursorPulses.filter((p) => p.seg === i)
    const ringIdx = pulses.length ? ++inputIndex : null
    const coinIdx = i === outroIdx && coinDir ? ++inputIndex : null
    for (let j = 1; j <= inputIndex; j++) {
      if (j === coinIdx) {
        args.push("-framerate", String(FPS), "-i", path.join(coinDir, "f%05d.png"))
        continue
      }
      const name =
        j === capIdx ? segmentCaption.get(i) : j === badgeIdx ? segmentBadge.get(i) : "ring"
      // No -loop: a one-shot image input decodes once and hits EOF, then
      // overlay's repeatlast holds it for the whole segment. Looping would
      // force a fresh 4K PNG decode for every output frame.
      args.push("-i", png(name))
    }

    // Base chain: fps → optional zoom crop → 4K normalize.
    let crop = null
    if (seg.zoom > 1) {
      const cw = Math.round(out.w / seg.zoom)
      const ch = Math.round(out.h / seg.zoom)
      const fx = (seg.focus?.x ?? viewport.width / 2) * ratio
      const fy = (seg.focus?.y ?? viewport.height / 2) * ratio
      crop = {
        w: cw,
        h: ch,
        x: Math.round(Math.min(Math.max(fx - cw / 2, 0), out.w - cw)),
        y: Math.round(Math.min(Math.max(fy - ch / 2, 0), out.h - ch)),
      }
    }
    const base = crop
      ? `fps=${FPS},crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},scale=${out.w}:${out.h}:flags=lanczos,setsar=1`
      : `fps=${FPS}${needsScale ? `,scale=${out.w}:${out.h}:flags=lanczos` : ""},setsar=1`
    const filters = [`[0:v]${base}[v0]`]
    let label = "v0"
    let next = 1
    const overlay = (idx, x, y, enable) => {
      const out = `v${next++}`
      filters.push(
        `[${label}][${idx}:v]overlay=${x}:${y}:enable='${enable}'[${out}]`,
      )
      label = out
    }
    if (capIdx !== null) overlay(capIdx, 0, 0, `lte(t,${fmt(seg.dur)})`)
    if (badgeIdx !== null) overlay(badgeIdx, 0, 0, `lte(t,${fmt(seg.dur)})`)
    if (ringIdx !== null) {
      for (const p of pulses) {
        const px = p.x * ratio
        const py = p.y * ratio
        const ox = crop ? (px - crop.x) * seg.zoom - RING_PX / 2 : px - RING_PX / 2
        const oy = crop ? (py - crop.y) * seg.zoom - RING_PX / 2 : py - RING_PX / 2
        const rel = Math.max(0, p.at - seg.outStart)
        overlay(ringIdx, Math.round(ox), Math.round(oy), `between(t,${fmt(rel)},${fmt(rel + 0.55)})`)
      }
    }
    if (coinIdx !== null) overlay(coinIdx, 0, 0, `lte(t,${fmt(seg.dur)})`)
    if (seg.fade) {
      const out = `v${next++}`
      filters.push(
        `[${label}]fade=t=in:st=0:d=0.45,fade=t=out:st=${fmt(Math.max(0, seg.dur - 0.45))}:d=0.45[${out}]`,
      )
      label = out
    }
    filters.push(`[${label}]format=yuv420p[vout]`)

    await ffmpeg([
      ...args,
      "-filter_complex",
      filters.join(";"),
      "-map",
      "[vout]",
      "-r",
      String(FPS),
      ...h264Args(),
      "-an",
      segFile,
    ])
  }

  // ---- concat + audio + mux -------------------------------------------------
  const concatList = path.join(workDir, "all.txt")
  await writeFile(concatList, `${segFiles.map((f) => `file ${quote(f)}`).join("\n")}\n`)
  const videoOnly = path.join(workDir, "video.mp4")
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", concatList, "-c", "copy", videoOnly])

  const audioFile = path.join(workDir, "mix.wav")
  await buildAudio({
    duration: timeline.duration,
    clicks: timeline.cursorPulses.map((p) => p.at),
    pops: timeline.captionPops,
    keys: timeline.keystrokes,
    out: audioFile,
    music: spec.music ?? true,
    clinks: coinClinks,
  })

  const name = path.basename(dir)
  const finalMp4 = path.join(dir, `${name}${suffix}.mp4`)
  await ffmpeg([
    "-i",
    videoOnly,
    "-i",
    audioFile,
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "160k",
    "-ar",
    "48000",
    "-movflags",
    "+faststart",
    "-shortest",
    finalMp4,
  ])

  const previewMp4 = path.join(dir, variant ? `preview-${variant}.mp4` : "preview-1080p.mp4")
  await ffmpeg([
    "-i",
    finalMp4,
    "-vf",
    portrait ? "scale=540:-2:flags=lanczos" : "scale=1920:1080:flags=lanczos",
    ...h264Args({ bitrate: "12M", crf: 23 }),
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    previewMp4,
  ])

  // ---- poster ----------------------------------------------------------------
  const posterBeat = spec.poster ? beatsData.beats.find((b) => b.id === spec.poster) : null
  const posterSrc = posterBeat?.frame
    ? path.join(framesDir, posterBeat.frame)
    : path.join(framesDir, frames.frames[Math.floor(frames.frames.length / 2)].file)
  await ffmpeg([
    "-i",
    posterSrc,
    "-vf",
    portrait ? "scale=640:-2" : "scale=1920:1080",
    path.join(dir, `poster${suffix}.png`),
  ])

  const probe = await ffprobe(finalMp4, "stream=width,height,r_frame_rate:format=duration")
  const files = {}
  for (const f of [finalMp4, previewMp4, path.join(dir, `poster${suffix}.png`)]) {
    files[path.basename(f)] = (await stat(f)).size
  }
  const build = {
    video: {
      width: probe.streams?.[0]?.width,
      height: probe.streams?.[0]?.height,
      fps: probe.streams?.[0]?.r_frame_rate,
      duration: probe.format?.duration,
    },
    specDuration: timeline.duration,
    segments: timeline.segments.map((s) => ({
      kind: s.kind,
      beat: s.beat ?? s.card,
      dur: s.dur,
      caption: s.caption,
      zoom: s.zoom,
    })),
    files,
  }
  await writeFile(path.join(dir, `shots${suffix}`, "build.json"), `${JSON.stringify(build, null, 2)}\n`)
  return build
}

// CLI: node render.mjs <tutorial-dir> [variant]
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const dir = path.resolve(process.argv[2] ?? ".")
  const variant = process.argv[3] || null
  const t0 = Date.now()
  buildTutorial(dir, variant)
    .then((build) => {
      console.log(
        `Built ${path.basename(dir)}${variant ? ` (${variant})` : ""}: ${build.video.width}x${build.video.height} ` +
          `${build.video.duration}s (${((Date.now() - t0) / 1000).toFixed(0)}s render)`,
      )
    })
    .catch((error) => {
      console.error(error.stack ?? String(error))
      process.exitCode = 1
    })
}
