/**
 * An attempt to undo what a gateway did to a message on its way to the mailbox.
 *
 * Exports and relays mangle transport: a byte order mark, an mbox separator line, LF where CRLF was
 * signed, blank lines appended at end of file. None of that was signed, and undoing it recovers a
 * signature that was always sound.
 *
 * Every repair here is transport-level. A repair that edited a header value or body content would
 * manufacture passes, so `RepairKind` is a closed set and adding a member is a security decision.
 */

import type { BodyHashStatus } from "@obsidion/mail-core"

export type RepairKind =
  /** Drop a UTF-8 byte order mark the exporter prepended. */
  | "strip-bom"
  /** Drop a leading mbox `From ` separator line. */
  | "strip-mbox-separator"
  /** Restore CRLF line endings mangled to bare LF or CR. */
  | "normalize-eol"
  /** Drop whitespace-only lines appended at end of file. */
  | "strip-trailing-blank-lines"

/** Applied in this order. Each rung is cumulative over the ones before it. */
export const REPAIR_LADDER: readonly RepairKind[] = [
  "strip-bom",
  "strip-mbox-separator",
  "normalize-eol",
  "strip-trailing-blank-lines",
]

export interface RepairResult {
  /** The rung that produced these bytes. */
  readonly repair: RepairKind
  /** Every repair applied to reach them, in ladder order. */
  readonly applied: readonly RepairKind[]
  /** False when the repair matched nothing, so the bytes are unchanged. */
  readonly changed: boolean
  /** Whether the repaired body canonicalises to the `bh=` the signature carries. */
  readonly bodyHash: BodyHashStatus
  /**
   * The repaired message octets. Input to a re-verify and nothing else: extension messaging is
   * JSON, so these never leave the service worker.
   */
  readonly bytes: Uint8Array
}
