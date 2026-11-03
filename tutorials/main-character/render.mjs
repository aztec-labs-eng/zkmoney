import { mkdir, writeFile, copyFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { ffmpeg, ffprobe, requireVideoTools } from "../_kit/lib/ffmpeg.mjs"
import { synthTrack } from "./music.mjs"
import spec from "./spec.js"

const dir = path.dirname(fileURLToPath(import.meta.url))
const work = path.join(dir, ".frames")
await mkdir(work, { recursive: true })
await requireVideoTools()
const encode = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-profile:v", "high", "-pix_fmt", "yuv420p"]
let time = 0
const beats = []
for (const scene of spec.scenes) {
  const output = path.join(work, `${scene.id}.mp4`)
  const move = scene.source
    ? `scale=${spec.width}:${spec.height},fps=60`
    : `zoompan=z='1+0.018*on/${scene.duration * 60}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=${spec.width}x${spec.height}:fps=60`
  await ffmpeg(["-loop", "1", "-framerate", "60", "-i", path.join(dir, "shots", `${scene.id}.png`), "-t", String(scene.duration), "-vf", `${move},fade=t=in:d=0.16,fade=t=out:st=${scene.duration - 0.16}:d=0.16`, ...encode, "-an", output])
  beats.push({ id: scene.id, start: time, duration: scene.duration, source: scene.source ?? null })
  time += scene.duration
  console.log(`Encoded ${scene.id} (${time}s)`)
}
await writeFile(path.join(work, "concat.txt"), spec.scenes.map((s) => `file '${path.join(work, `${s.id}.mp4`).replaceAll("'", "'\\''")}'`).join("\n"))
await synthTrack({ duration: time, out: path.join(work, "music.wav") })
const final = path.join(dir, "main-character.mp4")
await ffmpeg(["-f", "concat", "-safe", "0", "-i", path.join(work, "concat.txt"), "-i", path.join(work, "music.wav"), "-t", String(time), "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", final])
await ffmpeg(["-i", final, "-vf", "scale=1920:1080", "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-profile:v", "high", "-c:a", "copy", "-movflags", "+faststart", path.join(dir, "preview-1080p.mp4")])
await copyFile(path.join(dir, "shots/intro.png"), path.join(dir, "poster.png"))
await mkdir(path.join(dir, "review"), { recursive: true })
for (const beat of beats) {
  await ffmpeg(["-ss", String(beat.start + 1), "-i", final, "-frames:v", "1", "-vf", "scale=960:540", path.join(dir, "review", `${beat.id}.jpg`)])
}
const metadata = await ffprobe(final, "stream=codec_name,profile,width,height,r_frame_rate,sample_rate,duration")
await writeFile(path.join(dir, "shots/build.json"), JSON.stringify({ duration: time, beats, metadata }, null, 2) + "\n")
console.log(JSON.stringify(metadata))
