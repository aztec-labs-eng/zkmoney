import { ERROR_REPORT_MAX_FRAMES } from "@obsidion/core/constants"
import { scrubErrorText } from "@obsidion/core/errors"
import { defaultStackParser } from "@sentry/browser"

export interface ReportFrame {
  filename: string
  function?: string
  lineno?: number
  colno?: number
}

const SCRIPT = /\.[cm]?[jt]sx?$/

export function stackFrames(stack: string, origin: string): ReportFrame[] {
  return defaultStackParser(stack).map(({ filename, function: name, lineno, colno }) => {
    const path = filename?.startsWith(`${origin}/`)
      ? filename.slice(origin.length).split(/[?#]/)[0]!
      : ""
    return SCRIPT.test(path)
      ? { filename: path, function: name && scrubErrorText(name).slice(0, 256), lineno, colno }
      : { filename: "[external]" }
  })
}

export function reportFrames(stacks: string[], origin: string): ReportFrame[] {
  const parsed = stacks.map((stack) => stackFrames(stack, origin))
  const kept = parsed.map(() => 0)
  let left = ERROR_REPORT_MAX_FRAMES
  parsed
    .map((frames, i) => ({ length: frames.length, i }))
    .sort((a, b) => a.length - b.length)
    .forEach(({ length, i }, n, byLength) => {
      kept[i] = Math.min(length, Math.floor(left / (byLength.length - n)))
      left -= kept[i]
    })
  return parsed.flatMap((frames, i) => frames.slice(frames.length - kept[i]!))
}
