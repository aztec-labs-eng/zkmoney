import { execFile } from "node:child_process"
import { promisify } from "node:util"

const exec = promisify(execFile)

/** ffmpeg/ffprobe must be on PATH (brew install ffmpeg), or overridden via env. */
export const FFMPEG = process.env.TUTORIAL_FFMPEG ?? "ffmpeg"
export const FFPROBE = process.env.TUTORIAL_FFPROBE ?? "ffprobe"

export async function requireVideoTools() {
  try {
    await Promise.all([exec(FFMPEG, ["-version"]), exec(FFPROBE, ["-version"])])
  } catch {
    throw new Error(
      "ffmpeg and ffprobe are required. Install with `brew install ffmpeg`, " +
        "or point TUTORIAL_FFMPEG / TUTORIAL_FFPROBE at the binaries.",
    )
  }
}

export async function ffmpeg(args) {
  const { stderr } = await exec(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    maxBuffer: 16 * 1024 * 1024,
  })
  return stderr
}

/**
 * Encoder args for the main render. 4K60 through libx264 is far slower than
 * realtime, so on macOS we take the hardware encoder at a generous bitrate;
 * elsewhere we fall back to a fast software encode.
 */
export function h264Args({ bitrate = "45M", crf = 16 } = {}) {
  return process.platform === "darwin"
    ? ["-c:v", "h264_videotoolbox", "-b:v", bitrate, "-profile:v", "high"]
    : ["-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf)]
}

export async function ffprobe(file, entries = "stream=width,height,duration") {
  const { stdout } = await exec(FFPROBE, [
    "-v",
    "error",
    "-show_entries",
    entries,
    "-of",
    "json",
    file,
  ])
  return JSON.parse(stdout)
}
