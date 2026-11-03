import { mkdir } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { ffmpeg, ffprobe } from "./ffmpeg.mjs"

/**
 * Review helper: dumps frames from the built video as JPGs under
 * <dir>/review/. `--every N` (default 3s) plus `--at t1,t2,...` for specific
 * timestamps — use it at every caption boundary before shipping.
 */
async function main() {
  const dir = path.resolve(process.argv[2] ?? ".")
  const args = process.argv.slice(3)
  const variant = args.includes("--variant") ? args[args.indexOf("--variant") + 1] : null
  const suffix = variant ? `-${variant}` : ""
  const video = path.join(dir, `${path.basename(dir)}${suffix}.mp4`)
  const every = args.includes("--every") ? Number(args[args.indexOf("--every") + 1]) : 3
  const at = args.includes("--at") ? args[args.indexOf("--at") + 1].split(",").map(Number) : []
  const outDir = path.join(dir, `review${suffix}`)
  await mkdir(outDir, { recursive: true })
  const probe = await ffprobe(video, "format=duration")
  const duration = Number(probe.format.duration)
  // Regular sweep
  await ffmpeg([
    "-i",
    video,
    "-vf",
    `fps=1/${every},scale='if(gte(iw,ih),min(iw,1280),min(iw,540))':-2`,
    "-q:v",
    "5",
    path.join(outDir, "t%03d.jpg"),
  ])
  // Explicit timestamps
  for (const t of at) {
    await ffmpeg([
      "-ss",
      String(t),
      "-i",
      video,
      "-frames:v",
      "1",
      "-q:v",
      "3",
      path.join(outDir, `at-${t.toFixed(2)}s.jpg`),
    ])
  }
  console.log(`review frames in ${outDir} (video ${duration.toFixed(1)}s)`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
}
