/**
 * Which flavor of shared link a message, row, or bubble refers to: a `"pot"` (one payout, then
 * settled) or a `"group"` (long-running shared balance). The field is optional everywhere it
 * appears, so senders and rows that predate it keep reading as pots.
 */

export type PotKind = "pot" | "group"

/** Reads the flavor off any wire message or stored row. Absent or unrecognized = `"pot"`. */
export function potKindOf(source: unknown): PotKind {
  return (source as { potKind?: unknown } | null | undefined)?.potKind === "group" ? "group" : "pot"
}
