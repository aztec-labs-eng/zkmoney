/**
 * Render a string as a scannable QR code for the terminal.
 *
 * Uses the optional `qrcode` dependency via a dynamic import so the rest of the
 * CLI keeps working (printing the raw link) even where the package isn't
 * installed — the caller falls back to link-only output when this returns
 * `null`. `{ type: "terminal", small: true }` renders compact Unicode
 * half-block modules that a phone camera scans cleanly on a dark-background
 * terminal.
 */

/** Minimal shape we use from `qrcode`, so we don't couple to the exact option
 * unions in `@types/qrcode` (its `terminal` renderer typing is finicky). */
type QrToString = (
  text: string,
  opts: { type: "terminal"; small?: boolean },
) => Promise<string>

export async function renderQrToTerminal(text: string): Promise<string | null> {
  try {
    // `qrcode` is CJS; under ESM the named export may hang off `.default`.
    const mod = (await import("qrcode")) as unknown as {
      toString?: QrToString
      default?: { toString?: QrToString }
    }
    const toString = mod.toString ?? mod.default?.toString
    if (!toString) return null
    return await toString(text, { type: "terminal", small: true })
  } catch {
    return null
  }
}
