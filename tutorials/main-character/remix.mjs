import { rename } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { ffmpeg, ffprobe } from "../_kit/lib/ffmpeg.mjs"
import { synthTrack } from "./music.mjs"
import spec from "./spec.js"

const dir = path.dirname(fileURLToPath(import.meta.url))
const music = path.join(dir, "soundtrack.wav")
const duration = spec.scenes.reduce((total, scene) => total + scene.duration, 0)
await synthTrack({ duration, out: music })
for (const name of ["main-character", "preview-1080p"]) {
  const original = path.join(dir, `${name}.mp4`)
  const updated = path.join(dir, `.frames/${name}-remixed.mp4`)
  await ffmpeg(["-i", original, "-i", music, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-t", String(duration), "-movflags", "+faststart", updated])
  await rename(updated, original)
  console.log(name, JSON.stringify(await ffprobe(original, "stream=codec_name,width,height,duration,channels,sample_rate")))
}
