import { readFile, writeFile, mkdir } from "node:fs/promises"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { loadChromium } from "../../packages/web-wallet/scripts/ui-capture/capture-support.mjs"
import { ffmpeg, ffprobe } from "../_kit/lib/ffmpeg.mjs"
import { synthAudio } from "./audio.mjs"

const dir = path.dirname(fileURLToPath(import.meta.url))
const width = 1920
const height = 1080
const duration = 36
const fps = 60
const stillsOnly = process.argv.includes("--stills")
const atFlag = process.argv.indexOf("--at")
const reviewTimes =
  atFlag >= 0
    ? process.argv[atFlag + 1].split(",").map(Number)
    : [1.6, 5.5, 10.5, 16, 21.5, 25.5, 29.5, 32.4, 33.1, 34.5]

await mkdir(path.join(dir, ".frames"), { recursive: true })
await mkdir(path.join(dir, "shots"), { recursive: true })
let html = (await readFile(path.join(dir, "film.html"), "utf8")).replace(
  "__SEN__",
  `data:font/ttf;base64,${(
    await readFile(
      path.resolve(dir, "../../packages/web-wallet/public/fonts/Sen-VariableFont.ttf"),
    )
  ).toString("base64")}`,
)
const screensDir = path.join(dir, "shots", "screens")
const SCREEN_IDS = ["home", "send", "receive", "deposit"]
const dataUrl = async file => `data:image/png;base64,${(await readFile(file)).toString("base64")}`
const sources = {}
for (const id of SCREEN_IDS) {
  const file = path.join(screensDir, `${id}.png`)
  if (!existsSync(file)) {
    throw Error(`Missing captured screen ${id}.png — run \`node tutorials/all-in-one-place/capture.mjs\` first`)
  }
  sources[id] = await dataUrl(file)
}
sources.coin = await dataUrl(path.resolve(dir, "../im-back/coin.png"))
html = html.replace("__SOURCES__", JSON.stringify(sources))

const browser = await loadChromium(path.resolve(dir, "../..")).launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  await page.setContent(html)
  await page.evaluate(() => window.ready)
  if (!stillsOnly) {
    const encoder = spawn(
      "ffmpeg",
      [
        "-hide_banner", "-loglevel", "error", "-y", "-f", "image2pipe", "-vcodec", "mjpeg",
        "-framerate", String(fps), "-i", "pipe:0", "-c:v", "libx264", "-preset", "fast",
        "-crf", "18", "-profile:v", "high", "-pix_fmt", "yuv420p",
        path.join(dir, ".frames/picture.mp4"),
      ],
      { stdio: ["pipe", "inherit", "inherit"] },
    )
    const done = once(encoder, "close")
    try {
      for (let i = 0; i < duration * fps; i++) {
        await page.evaluate(t => window.render(t), i / fps)
        const frame = await page.screenshot({ type: "jpeg", quality: 95 })
        if (!encoder.stdin.write(frame)) await once(encoder.stdin, "drain")
        if (i % (fps * 5) === 0) console.log(`Rendered ${i / fps}s / ${duration}s`)
      }
      encoder.stdin.end()
      const [code] = await done
      if (code !== 0) throw Error(`ffmpeg exited ${code}`)
    } catch (error) {
      encoder.kill()
      throw error
    }
  }
  for (const [index, time] of reviewTimes.entries()) {
    await page.evaluate(t => window.render(t), time)
    await page.screenshot({
      path: path.join(dir, "shots", `${String(index + 1).padStart(2, "0")}-t${time}.png`),
    })
  }
} finally {
  await browser.close()
}
if (!stillsOnly) {
  await synthAudio({ duration, out: path.join(dir, ".frames/music.wav") })
  await ffmpeg([
    "-i", path.join(dir, ".frames/picture.mp4"), "-i", path.join(dir, ".frames/music.wav"),
    "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k",
    "-ar", "48000", "-t", String(duration), "-movflags", "+faststart",
    path.join(dir, "all-in-one-place.mp4"),
  ])
  await ffmpeg([
    "-i", path.join(dir, "all-in-one-place.mp4"), "-vf", "scale=1920:1080", "-c:v", "libx264",
    "-preset", "fast", "-crf", "21", "-c:a", "copy", "-movflags", "+faststart",
    path.join(dir, "preview-1080p.mp4"),
  ])
  await ffmpeg([
    "-ss", "5.5", "-i", path.join(dir, "all-in-one-place.mp4"), "-frames:v", "1",
    path.join(dir, "poster.png"),
  ])
  const metadata = await ffprobe(
    path.join(dir, "all-in-one-place.mp4"),
    "stream=codec_name,profile,width,height,r_frame_rate,sample_rate,channels,duration",
  )
  await writeFile(
    path.join(dir, "shots", "build.json"),
    JSON.stringify({ duration, fps, reviewTimes, metadata }, null, 2),
  )
  console.log(JSON.stringify(metadata))
}
console.log(stillsOnly ? "Review frames ready" : "Complete")
