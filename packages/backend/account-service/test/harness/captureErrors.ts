/**
 * Collect console.error lines — the only observation point for faults that never reach the wire
 * (background settle, sweep passes). The formatter is injectable for errors whose class carries
 * the signal and whose message is empty.
 */
const defaultFormat = (a: unknown): string => (a instanceof Error ? a.message : String(a))

export function captureErrors(format: (arg: unknown) => string = defaultFormat): {
  lines: string[]
  restore: () => void
} {
  const lines: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => {
    lines.push(args.map(format).join(" "))
  }
  return { lines, restore: () => (console.error = original) }
}
