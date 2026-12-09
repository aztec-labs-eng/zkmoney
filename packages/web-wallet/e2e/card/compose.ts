/**
 * The compositor of the card recordings. For each flow it reads `<flow>.webm` and `<flow>.json` (steps.ts) from the
 * recordings directory, renders the diagram frames (frames.ts), and writes `<flow>.mp4` and `<flow>.gif`: the video
 * from `beginMs` on the left and the diagram on the right, both at OUTPUT_HEIGHT, so the phone video keeps its size. The frame of step k shows from the
 * start of step k to the start of step k + 1. After the video ends, the last video frame stays beside the final
 * diagram frame for FINAL_HOLD_MS.
 *
 *   pnpm --filter @obsidion/web-wallet exec tsx e2e/card/compose.ts [flow ...]
 *
 * With no flow it composes each flow that has a recording. It needs ffmpeg, ffprobe and npx.
 */
import { execFile } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { promisify } from "node:util"
import { renderFrames } from "./frames"
import { FLOWS, flowOf } from "./sequences"
import { outputDir, type StepTimes } from "./steps"

const run = promisify(execFile)

/** How long the final diagram frame shows after the video ends. */
export const FINAL_HOLD_MS = 3000
/** The height of both halves: the 879 px of the phone, made even for H.264. */
export const OUTPUT_HEIGHT = 880
const MP4_FPS = 25
const GIF_FPS = 10
const GIF_MAX_WIDTH = 1400

/**
 * How long each diagram frame shows, in milliseconds. `starts` has the start of each step from the video start, in
 * sequence order. Frame 0 (the actors) shows until the first step, frame k + 1 shows step k, and the final frame
 * shows for `holdMs` after the video ends.
 */
export function frameDurations(
  starts: number[],
  videoMs: number,
  holdMs = FINAL_HOLD_MS,
): number[] {
  if (starts.length === 0) throw new Error("A recording needs at least one step time.")
  starts.forEach((start, i) => {
    if (start < (starts[i - 1] ?? 0))
      throw new Error(`Step ${i} starts at ${start} ms, before the step before it.`)
  })
  if (starts.at(-1)! > videoMs)
    throw new Error(
      `The last step starts at ${starts.at(-1)} ms, after the video ends at ${videoMs} ms.`,
    )
  const ends = [...starts, videoMs]
  return [starts[0]!, ...starts.map((start, i) => ends[i + 1]! - start), holdMs]
}

/** The ffmpeg concat list that shows each frame for its duration. A frame with no duration is left out. */
export function concatList(frames: string[], durationsMs: number[]): string {
  const lines: string[] = []
  frames.forEach((frame, i) => {
    const ms = durationsMs[i]!
    if (ms <= 0) return
    lines.push(`file '${frame.replaceAll("'", "'\\''")}'`, `duration ${(ms / 1000).toFixed(3)}`)
  })
  // The concat demuxer takes the duration of the last entry only when the file comes once more.
  lines.push(lines.at(-2)!)
  return `${lines.join("\n")}\n`
}

async function videoMs(path: string): Promise<number> {
  // A Playwright WebM often has no duration in its header. Decoding gives the time of the last frame.
  const { stderr } = await run("ffmpeg", ["-hide_banner", "-i", path, "-f", "null", "-"], {
    maxBuffer: 64 << 20,
  })
  const times = [...stderr.matchAll(/time=(\d+):(\d+):(\d+\.\d+)/g)]
  const last = times.at(-1)
  if (!last) throw new Error(`ffmpeg gave no time for ${path}.`)
  return Math.round((Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3])) * 1000)
}

async function imageSize(path: string): Promise<{ width: number; height: number }> {
  const { stdout } = await run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height",
    "-of",
    "csv=p=0",
    path,
  ])
  const [width, height] = stdout.trim().split(",").map(Number)
  return { width: width!, height: height! }
}

/** Writes `<flow>.mp4` and `<flow>.gif` into `dir`, and gives their paths. */
export async function compose(flowKey: string, dir = outputDir()) {
  const flow = flowOf(flowKey)
  const times = JSON.parse(readFileSync(join(dir, `${flow.key}.json`), "utf8")) as StepTimes
  const ids = flow.steps.map((s) => s.id)
  if (times.steps.map((s) => s.id).join() !== ids.join()) {
    throw new Error(
      `${flow.key}.json has the steps [${times.steps
        .map((s) => s.id)
        .join(", ")}], and the sequence has [${ids.join(", ")}].`,
    )
  }
  const video = join(dir, times.video)
  // Each time counts from the begin of the flow, where the trimmed video starts.
  // The cuts, from the start of the flow, and the time that each leaves out before a moment of the video.
  const cuts = (times.cuts ?? []).map((c) => ({
    startMs: Math.max(0, c.startMs - times.beginMs),
    endMs: Math.max(0, c.endMs - times.beginMs),
  }))
  const shift = (ms: number) =>
    ms - cuts.reduce((sum, c) => sum + Math.max(0, Math.min(ms, c.endMs) - c.startMs), 0)
  const durationMs = shift((await videoMs(video)) - times.beginMs)
  const starts = times.steps.map((s) => shift(s.startMs - times.beginMs))
  const select =
    cuts.length > 0
      ? `,select='not(${cuts
          .map((c) => `between(t,${(c.startMs / 1000).toFixed(3)},${(c.endMs / 1000).toFixed(3)})`)
          .join("+")})',setpts=N/${MP4_FPS}/TB`
      : ""
  const frames = await renderFrames(flow, join(dir, "frames"))
  const list = join(dir, "frames", `${flow.key}.txt`)
  writeFileSync(list, concatList(frames, frameDurations(starts, durationMs)))
  // Each frame gets the size of the largest frame, then the diagram is scaled to the output height.
  const sizes = await Promise.all(frames.map(imageSize))
  const even = (n: number) => Math.ceil(n / 2) * 2
  const width = even(Math.max(...sizes.map((size) => size.width)))
  const height = even(Math.max(...sizes.map((size) => size.height)))
  const out = OUTPUT_HEIGHT
  const hold = (FINAL_HOLD_MS / 1000).toFixed(3)
  const graph = [
    `[0:v]trim=start=${(times.beginMs / 1000).toFixed(
      3,
    )},setpts=PTS-STARTPTS,fps=${MP4_FPS}${select},scale=-2:${out},tpad=stop_mode=clone:stop_duration=${hold},setsar=1[left]`,
    `[1:v]fps=${MP4_FPS},pad=${width}:${height}:0:0:white,scale=-2:${out},setsar=1[right]`,
    "[left][right]hstack=inputs=2:shortest=1,format=yuv420p[out]",
  ].join(";")
  const mp4 = join(dir, `${flow.key}.mp4`)
  await run("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-i",
    video,
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    list,
    "-filter_complex",
    graph,
    "-map",
    "[out]",
    "-c:v",
    "libx264",
    "-crf",
    "23",
    "-movflags",
    "+faststart",
    mp4,
  ])
  const gif = join(dir, `${flow.key}.gif`)
  const palette = `fps=${GIF_FPS},scale='min(${GIF_MAX_WIDTH},iw)':-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`
  await run("ffmpeg", ["-y", "-loglevel", "error", "-i", mp4, "-vf", palette, "-loop", "0", gif])
  return { mp4, gif }
}

async function main(keys: string[]) {
  const dir = outputDir()
  const chosen =
    keys.length > 0
      ? keys
      : FLOWS.map((f) => f.key).filter((key) => existsSync(join(dir, `${key}.json`)))
  if (chosen.length === 0)
    throw new Error(`${dir} has no recording. Run the recorder first (e2e/card/README.md).`)
  for (const key of chosen) {
    const { mp4, gif } = await compose(key, dir)
    console.log(`${key}: ${basename(mp4)}, ${basename(gif)} in ${dir}`)
  }
}

if (process.argv[1]?.endsWith("compose.ts")) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error)
    process.exit(1)
  })
}
