import { readFile, writeFile, mkdir } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { loadChromium } from "../../packages/web-wallet/scripts/ui-capture/capture-support.mjs"
import { ffmpeg, ffprobe } from "../_kit/lib/ffmpeg.mjs"
import { synthAudio } from "./audio.mjs"

const dir = path.dirname(fileURLToPath(import.meta.url))
const forX = process.argv.includes("--x")
const width = 1080
const height = forX ? 1350 : 1920
const format = forX ? "x" : "vertical"
const outputName = forX ? "share-your-name-x-hook-8s" : "share-your-name-hook-8s"
const duration = 8
const fps = forX ? 30 : 60
const stillsOnly = process.argv.includes("--stills")
const reviewTimes = [0.6, 2.5, 4.0, 4.5, 5.0, 7.9]

await mkdir(path.join(dir, `.frames/${format}`), { recursive: true })
await mkdir(path.join(dir, `shots/${format}`), { recursive: true })
let html = (await readFile(path.join(dir, "film.html"), "utf8")).replace(
  "__SEN__",
  `data:font/ttf;base64,${(
    await readFile(
      path.resolve(dir, "../../packages/web-wallet/public/fonts/Sen-VariableFont.ttf"),
    )
  ).toString("base64")}`,
)
const source = await readFile(path.join(path.resolve(dir, "../.."), "packages/design-system/src/components/Icon.tsx"), "utf8")
const eye = source.slice(source.indexOf('  "eye-off": {'), source.indexOf('  "filter": {'))
const paths = [...eye.matchAll(/<path d="([^"]+)"/g)].map(m => `<path d="${m[1]}"/>`).join("")
if (!paths) throw Error("Missing eye-off asset")
const svg = `<svg viewBox="0 0 24 24" fill="none" stroke="url(#brand)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><defs><linearGradient id="brand"><stop stop-color="#A000FF"/><stop offset="1" stop-color="#0099FF"/></linearGradient></defs>${paths}</svg>`
html = html.replace("__EYE__", svg)
if (forX) html = html.replace("<body>", '<body class="x">')
const browser = await loadChromium(path.resolve(dir, "../..")).launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  await page.setContent(html)
  await page.evaluate(() => window.ready)
  if (!stillsOnly) {
    const encoder = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y", "-f", "image2pipe", "-vcodec", "mjpeg",
      "-framerate", String(fps), "-i", "pipe:0", "-c:v", "libx264", "-preset", "fast", "-crf", "18",
      "-vf", "scale=in_range=full:out_range=tv,format=yuv420p",
      "-color_range", "tv", "-profile:v", "high", "-pix_fmt", "yuv420p", path.join(dir, `.frames/${format}/picture.mp4`),
    ], { stdio: ["pipe", "inherit", "inherit"] })
    const done = once(encoder, "close")
    try {
      for (let i = 0; i < duration * fps; i++) {
        await page.evaluate((t) => window.render(t), i / fps)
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
  await mkdir(path.join(dir, `shots/${format}`), { recursive: true })
  for (const [index, time] of reviewTimes.entries()) {
    await page.evaluate((t) => window.render(t), time)
    await page.screenshot({ path: path.join(dir, `shots/${format}`, `${String(index + 1).padStart(2, "0")}-t${time}.png`) })
  }
  if (forX) {
    for (const [name, time] of [["start-frame-x.png", 0], ["end-frame-x.png", duration - 1 / fps]]) {
      await page.evaluate(t => window.render(t), time)
      await page.screenshot({ path: path.join(dir, name) })
    }
  }
} finally {
  await browser.close()
}
if (!stillsOnly) {
  await synthAudio({ duration, out: path.join(dir, `.frames/${format}/music.wav`) })
  await ffmpeg([
    "-i", path.join(dir, `.frames/${format}/picture.mp4`), "-i", path.join(dir, `.frames/${format}/music.wav`),
    "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac",
    "-b:a", "256k", "-ar", "48000", "-t", String(duration), "-movflags", "+faststart",
    path.join(dir, `${outputName}.mp4`),
  ])
  await ffmpeg([
    "-i", path.join(dir, `${outputName}.mp4`), "-vf", forX ? "scale=720:900" : "scale=720:1280", "-c:v", "libx264",
    "-preset", "fast", "-crf", "21", "-c:a", "copy", "-movflags", "+faststart",
    path.join(dir, `${outputName}-preview.mp4`),
  ])
  await ffmpeg([
    "-ss", "6", "-i", path.join(dir, `${outputName}.mp4`), "-frames:v", "1",
    path.join(dir, `${outputName}-poster.png`),
  ])
  const metadata = await ffprobe(
    path.join(dir, `${outputName}.mp4`),
    "stream=codec_name,profile,width,height,r_frame_rate,sample_rate,channels,duration",
  )
  await writeFile(
    path.join(dir, `shots/${format}`, "build.json"),
    JSON.stringify({ duration, fps, reviewTimes, metadata }, null, 2),
  )
  console.log(JSON.stringify(metadata))
}
console.log(stillsOnly ? "Review frames ready" : "Complete")
