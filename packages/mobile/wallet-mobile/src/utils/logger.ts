/**
 * Wallet-mobile logger — same contract as front-core's `logger` (its twin for front-core-internal
 * code), duplicated here so leaf mobile modules don't depend on the front-core barrel: tests mock
 * "@obsidion/front-core" with per-file factories that enumerate exports, and the barrel drags the
 * whole package graph into modules that otherwise need none of it. Routine output is gated so
 * release builds stay silent (iOS console output lands in the globally-readable os_log); release
 * bundles additionally strip the underlying console calls via babel-plugin-transform-remove-console
 * (`error` excluded).
 */

// RN bundles define __DEV__ (false in release); node/tests leave it undefined → logging on.
let enabled: boolean = (globalThis as { __DEV__?: boolean }).__DEV__ !== false

/** Gates log/info/debug/warn. `error` always emits. */
export function setLoggingEnabled(value: boolean): void {
  enabled = value
}

export function isLoggingEnabled(): boolean {
  return enabled
}

export const logger = {
  log: (...args: unknown[]): void => {
    if (enabled) console.log(...args)
  },
  info: (...args: unknown[]): void => {
    if (enabled) console.info(...args)
  },
  debug: (...args: unknown[]): void => {
    if (enabled) console.debug(...args)
  },
  warn: (...args: unknown[]): void => {
    if (enabled) console.warn(...args)
  },
  /** Always emits — real failures must reach release crash logs. */
  error: (...args: unknown[]): void => {
    console.error(...args)
  },
}
