import type { EngineFailure } from "@obsidion/mobile-engine/protocol"

/** What the app reports of a screen that crashed: the error, and the components it rendered in. */
export interface Crash {
  name: string
  message: string
  /** The components' names alone, innermost first. */
  components: string
}

/** The fault a crash's Report sends, which the app's own reports hold under one id. */
export const CRASHED: EngineFailure = { code: "app.crashed", report: "crash" }

/** How many components a report names, and how long its message runs. */
const COMPONENTS_KEPT = 12
const MESSAGE_MAX = 300
const NAME_MAX = 64

/** A component stack's line, as React writes one: "at Root (…)" or "in Root (…)". */
const COMPONENT = /^\s*(?:at|in)\s+([^\s(]+)/

/** `value` as text, or none when even that throws. */
function text(value: unknown): string {
  try {
    return String(value)
  } catch {
    return ""
  }
}

/**
 * The report of `error`, thrown while the components `componentStack` lists rendered. It keeps
 * their names alone, none of the stack's files, and never throws, whatever was thrown.
 */
export function crashOf(error: unknown, componentStack?: string | null): Crash {
  try {
    const thrown = error instanceof Error
    const components = (componentStack ?? "")
      .split("\n")
      .flatMap((line) => COMPONENT.exec(line)?.[1] ?? [])
      .slice(0, COMPONENTS_KEPT)
    return {
      name: (thrown ? text(error.name) : typeof error).slice(0, NAME_MAX),
      message: text(thrown ? error.message : error).slice(0, MESSAGE_MAX),
      components: components.join(" < "),
    }
  } catch {
    return { name: "unknown", message: "", components: "" }
  }
}
