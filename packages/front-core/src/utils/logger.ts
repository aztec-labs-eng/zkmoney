/**
 * App-wide logger — use instead of `console` in front-core and wallet-mobile. Routine output is
 * gated so release builds stay silent: on iOS, console output lands in the globally-readable
 * system log (os_log), which must never see key material or account internals. The mobile release
 * bundle additionally strips the underlying console calls (babel-plugin-transform-remove-console,
 * `error` excluded).
 */

// RN bundles define __DEV__ (false in release); web/node/tests leave it undefined → logging on.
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
