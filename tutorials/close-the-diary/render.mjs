import { readFile, writeFile, mkdir } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { loadChromium } from "../../packages/web-wallet/scripts/ui-capture/capture-support.mjs"
import { ffmpeg, ffprobe } from "../_kit/lib/ffmpeg.mjs"
import { synthTrack } from "../main-character/music.mjs"

const dir = path.dirname(fileURLToPath(import.meta.url))
const xFormat = process.argv.includes("--x")
const suffix = xFormat ? "-x" : ""
const width = xFormat ? 1920 : 1080
const height = xFormat ? 1080 : 1350
const duration = 34
const fps = 60
const stillsOnly = process.argv.includes("--stills")
const reviewTimes = [1.6, 7.7, 9.8, 12.3, 14.3, 17.7, 21.6, 25.4, 31.5]
await mkdir(path.join(dir, ".frames"), { recursive: true })
let html = (await readFile(path.join(dir, "film.html"), "utf8"))
  .replace("../font.ttf", `data:font/ttf;base64,${(await readFile(path.resolve(dir, "../../packages/web-wallet/public/fonts/Sen-VariableFont.ttf"))).toString("base64")}`)
  .replace("../wallet.jpg", `data:image/jpeg;base64,${(await readFile(path.join(dir, "wallet.jpg"))).toString("base64")}`)
if (xFormat) html = html.replace("</script>", `${await readFile(path.join(dir, "x-layout.js"), "utf8")}\n</script>`)
const browser = await loadChromium(path.resolve(dir, "../..")).launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  await page.setContent(html)
  await page.evaluate(() => window.ready)
  if (!stillsOnly) {
    const encoder = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y", "-f", "image2pipe", "-vcodec", "mjpeg",
      "-framerate", String(fps), "-i", "pipe:0", "-c:v", "libx264", "-preset", "fast", "-crf", "18",
      "-profile:v", "high", "-pix_fmt", "yuv420p", path.join(dir, `.frames/picture${suffix}.mp4`),
    ], { stdio: ["pipe", "inherit", "inherit"] })
    const done = once(encoder, "close")
    try {
      for (let i = 0; i < duration * fps; i++) {
        await page.evaluate(t => window.render(t), i / fps)
        const frame = await page.screenshot({ type: "jpeg", quality: 95 })
        if (!encoder.stdin.write(frame)) await once(encoder.stdin, "drain")
        if (i % (fps * 4) === 0) console.log(`Rendered ${i / fps}s / ${duration}s`)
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
    await page.screenshot({ path: path.join(dir, "shots", `revised${suffix}-${index}.png`) })
  }
} finally {
  await browser.close()
}
if (!stillsOnly) {
  await synthTrack({ duration, out: path.join(dir, ".frames/music.wav") })
  await ffmpeg([
    "-i", path.join(dir, `.frames/picture${suffix}.mp4`), "-i", path.join(dir, ".frames/music.wav"),
    "-map", "0:v", "-map", "1:a", "-af", "volume=0.6", "-c:v", "copy", "-c:a", "aac",
    "-b:a", "256k", "-ar", "48000", "-t", String(duration), "-movflags", "+faststart",
    path.join(dir, `close-the-diary${suffix}.mp4`),
  ])
  await ffmpeg([
    "-i", path.join(dir, `close-the-diary${suffix}.mp4`), "-vf", xFormat ? "scale=1280:720" : "scale=864:1080", "-c:v", "libx264",
    "-preset", "fast", "-crf", "21", "-c:a", "copy", "-movflags", "+faststart", path.join(dir, `preview${suffix}.mp4`),
  ])
  await ffmpeg([
    "-ss", "1.6", "-i", path.join(dir, `close-the-diary${suffix}.mp4`), "-frames:v", "1", path.join(dir, `poster${suffix}.png`),
  ])
  const metadata = await ffprobe(path.join(dir, `close-the-diary${suffix}.mp4`),
    "stream=codec_name,profile,width,height,r_frame_rate,sample_rate,channels,duration")
  await writeFile(path.join(dir, `shots/build${suffix}.json`), JSON.stringify({ duration, fps, reviewTimes, metadata }, null, 2))
  console.log(JSON.stringify(metadata))
}
console.log(stillsOnly ? "Review frames ready" : "Complete")
