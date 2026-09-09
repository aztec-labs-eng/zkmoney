/**
 * Repairs for damage an export adds to a message, applied as a ladder so the measurement can say
 * which repair earned each recovered signature.
 *
 * Strictly transport-layer. Nothing here may touch a header value or body content: a repair that
 * edits signed material would manufacture passes and make the numbers a lie.
 */

export type Transform = {
  name: string
  describe: string
  apply: (raw: string) => string
}

export const TRANSFORMS: Transform[] = [
  {
    name: "strip-bom",
    describe: "Remove a UTF-8 byte order mark the exporter prepended",
    apply: (raw) => raw.replace(/^\xEF\xBB\xBF/, ""),
  },
  {
    name: "strip-mbox-separator",
    describe: "Remove a leading mbox `From ` separator line",
    apply: (raw) => raw.replace(/^From [^\r\n]*\r?\n/, ""),
  },
  {
    name: "crlf",
    describe: "Restore CRLF line endings mangled to bare LF or CR",
    apply: (raw) => raw.replace(/\r\n|\r|\n/g, "\r\n"),
  },
  {
    name: "strip-trailing-blank-lines",
    describe: "Drop whitespace-only lines appended at end of file",
    apply: (raw) => raw.replace(/(?:[ \t]*\r?\n)+$/, "\r\n"),
  },
]

export type SanitizeStep = {
  transform: Transform
  raw: string
}

/** Cumulative ladder: each rung is the message with every transform up to that point applied. */
export function sanitizeLadder(raw: string): SanitizeStep[] {
  const steps: SanitizeStep[] = []
  let current = raw
  for (const transform of TRANSFORMS) {
    const next = transform.apply(current)
    if (next !== current) steps.push({ transform, raw: next })
    current = next
  }
  return steps
}
