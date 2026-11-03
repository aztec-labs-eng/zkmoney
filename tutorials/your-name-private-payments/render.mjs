import { readFile, writeFile, mkdir } from "node:fs/promises"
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
const duration = 5
const fps = 60
const stillsOnly = process.argv.includes("--stills")
const reviewTimes = [0.6, 1.45, 2.1, 4.8]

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
const iconSource = await readFile(path.resolve(dir, "../../packages/design-system/src/components/Icon.tsx"), "utf8")
const definitions = iconSource.slice(iconSource.indexOf("const ICONS:"))
const entries = [...definitions.matchAll(/^  "([a-z-]+)": \{/gm)]
const needed = ["wallet", "coins", "at", "link", "fingerprint", "eye-off", "check-seal", "arrow-down", "check"]
const icons = {}
for (const name of needed) {
  const index = entries.findIndex(entry => entry[1] === name)
  if (index < 0) throw Error(`Missing brand icon ${name}`)
  const body = definitions.slice(entries[index].index, entries[index + 1]?.index ?? definitions.length)
  const shapes = [...body.matchAll(/<(path|circle|rect)\b([\s\S]*?)\/>/g)].map(match => ({
    tag: match[1],
    attrs: Object.fromEntries([...match[2].matchAll(/([a-zA-Z-]+)="([^"]*)"/g)].map(attr => [attr[1] === "fillRule" ? "fill-rule" : attr[1], attr[2]])),
  }))
  if (!shapes.length) throw Error(`No literal vector shapes for ${name}`)
  icons[name] = { viewBox: (body.match(/viewBox: "([^"]+)"/)?.[1] ?? "0 0 24 24").split(" ").map(Number), stroke: body.includes("stroke: true"), shapes }
}
html = html.replace("__ICONS__", JSON.stringify(icons))
await writeFile(path.join(dir, "shots", "brand-icons.json"), JSON.stringify(icons, null, 2))
const browser = await loadChromium(path.resolve(dir, "../..")).launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  await page.setContent(html)
  await page.evaluate(() => window.ready)
  if (!stillsOnly) {
    const encoder = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y", "-f", "image2pipe", "-vcodec", "mjpeg",
      "-framerate", String(fps), "-i", "pipe:0", "-c:v", "libx264", "-preset", "fast", "-crf", "18",
      "-profile:v", "high", "-pix_fmt", "yuv420p", path.join(dir, ".frames/picture.mp4"),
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
  await mkdir(path.join(dir, "shots"), { recursive: true })
  for (const [index, time] of reviewTimes.entries()) {
    await page.evaluate((t) => window.render(t), time)
    await page.screenshot({ path: path.join(dir, "shots", `${String(index + 1).padStart(2, "0")}-t${time}.png`) })
  }
} finally {
  await browser.close()
}
if (!stillsOnly) {
  await synthAudio({ duration, out: path.join(dir, ".frames/music.wav") })
  await ffmpeg([
    "-i", path.join(dir, ".frames/picture.mp4"), "-i", path.join(dir, ".frames/music.wav"),
    "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac",
    "-b:a", "256k", "-ar", "48000", "-t", String(duration), "-movflags", "+faststart",
    path.join(dir, "your-name-private-payments.mp4"),
  ])
  await ffmpeg([
    "-i", path.join(dir, "your-name-private-payments.mp4"), "-vf", "scale=960:540", "-c:v", "libx264",
    "-preset", "fast", "-crf", "21", "-c:a", "copy", "-movflags", "+faststart",
    path.join(dir, "preview.mp4"),
  ])
  await ffmpeg([
    "-ss", "3", "-i", path.join(dir, "your-name-private-payments.mp4"), "-frames:v", "1",
    path.join(dir, "poster.png"),
  ])
  const metadata = await ffprobe(
    path.join(dir, "your-name-private-payments.mp4"),
    "stream=codec_name,profile,width,height,r_frame_rate,sample_rate,channels,duration",
  )
  await writeFile(
    path.join(dir, "shots", "build.json"),
    JSON.stringify({ duration, fps, reviewTimes, metadata }, null, 2),
  )
  console.log(JSON.stringify(metadata))
}
console.log(stillsOnly ? "Review frames ready" : "Complete")
