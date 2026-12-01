import { scrubErrorText } from "@obsidion/core/errors"
import { defaultStackParser } from "@sentry/browser"

export interface ReportFrame {
  filename: string
  function?: string
  lineno?: number
  colno?: number
}

const SCRIPT = /\.[cm]?[jt]sx?$/

/**
 * A stack as frames, oldest call first. A frame keeps its path, scrubbed function and position only
 * when it is one of the wallet's own scripts. Any other, such as an extension's or an inline
 * script's (whose file is the page URL), says only that it is `[external]`.
 */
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

/** zkmoney-api refuses a report that sends more frames than this (`ErrorReportSchema`). */
const MAX_FRAMES = 64

/**
 * The frames of a report's stacks, in order, at most `MAX_FRAMES` in all. The shortest stacks keep
 * all their frames and the rest share what is left evenly. A stack over its share drops its oldest
 * calls, so every stack keeps the frames nearest its throw.
 */
export function reportFrames(stacks: string[], origin: string): ReportFrame[] {
  const parsed = stacks.map((stack) => stackFrames(stack, origin))
  const kept = parsed.map(() => 0)
  let left = MAX_FRAMES
  parsed
    .map((frames, i) => ({ length: frames.length, i }))
    .sort((a, b) => a.length - b.length)
    .forEach(({ length, i }, n, byLength) => {
      kept[i] = Math.min(length, Math.floor(left / (byLength.length - n)))
      left -= kept[i]
    })
  return parsed.flatMap((frames, i) => frames.slice(frames.length - kept[i]!))
}
