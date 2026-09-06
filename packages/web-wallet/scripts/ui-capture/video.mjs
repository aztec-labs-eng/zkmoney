import { execFile } from "node:child_process"
import { promisify } from "node:util"

const exec = promisify(execFile)

export async function requireVideoTools() {
  await Promise.all([exec("ffmpeg", ["-version"]), exec("ffprobe", ["-version"])])
}

export async function videoDimensions(file) {
  const { stdout } = await exec("ffprobe", [
    "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
    "-of", "json", file,
  ])
  const [{ width, height }] = JSON.parse(stdout).streams
  return { width, height }
}

export async function finishVideo(input, output, viewport) {
  // Playwright encodes even dimensions. Crop its padded recording to the CSS viewport.
  // VP9 with 4:4:4 chroma preserves odd heights (879 and 667) without losing the final row.
  await exec("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", "-i", input,
    "-vf", `crop=${viewport.width}:${viewport.height}:0:0:exact=1,format=yuv444p`,
    "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-crf", "32", "-b:v", "0",
    "-an", output,
  ])
  const size = await videoDimensions(output)
  if (size.width !== viewport.width || size.height !== viewport.height) {
    throw new Error(`Recording size ${JSON.stringify(size)} differs from the viewport`)
  }
  return size
}
