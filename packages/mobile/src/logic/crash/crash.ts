import type { EngineFailure, EngineRequests } from "@obsidion/mobile-engine/protocol"

/** What the app reports of a screen that crashed: the error's name and message. */
export type Crash = Omit<EngineRequests["reportCrash"]["params"], "title">

/** The fault a crash's Report sends, which the app's own reports hold under one id. */
export const CRASHED: EngineFailure = { code: "app.crashed", report: "crash" }

/** How long a report's error name and message run. */
const NAME_MAX = 64
const MESSAGE_MAX = 300

/** The report of `error`, which never throws, whatever was thrown. */
export function crashOf(error: unknown): Crash {
  try {
    const thrown = error instanceof Error
    return {
      name: (thrown ? String(error.name) : typeof error).slice(0, NAME_MAX),
      message: String(thrown ? error.message : error).slice(0, MESSAGE_MAX),
    }
  } catch {
    return { name: "unknown", message: "" }
  }
}
