import { appendFileSync } from "node:fs"
import { createInterface } from "node:readline"
import type { Readable } from "node:stream"

/** Keep complete per-suite artifacts while making concurrent output attributable in CI. */
export function captureLiveOutput(
  stream: Readable,
  label: string,
  fd: number,
  print: (line: string) => void = console.log,
) {
  stream.on("data", (chunk) => appendFileSync(fd, chunk))
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  lines.on("line", (line) => print(`[${label}] ${line}`))
}

/** Escape workflow command data so a multi-line error remains one annotation. */
export function failureAnnotation(title: string, message: string, file: string) {
  const data = (value: string) =>
    value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")
  const property = (value: string) => data(value).replaceAll(":", "%3A").replaceAll(",", "%2C")
  return `::error file=${property(file)},title=${property(title)}::${data(message)}`
}
