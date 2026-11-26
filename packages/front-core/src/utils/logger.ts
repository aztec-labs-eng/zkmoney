/** App-wide logger — use instead of `console` in front-core. */
export const logger = {
  log: (...args: unknown[]): void => console.log(...args),
  info: (...args: unknown[]): void => console.info(...args),
  debug: (...args: unknown[]): void => console.debug(...args),
  warn: (...args: unknown[]): void => console.warn(...args),
  error: (...args: unknown[]): void => console.error(...args),
}
