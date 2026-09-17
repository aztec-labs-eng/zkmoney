import { appendFileSync } from "node:fs"
import { createInterface } from "node:readline"
import type { Readable } from "node:stream"

/** Tee a child's stream into its log file while echoing it live; a prefix labels interleaved children. */
export function captureLiveOutput(
  stream: Readable,
  fd: number,
  print: (line: string) => void = console.log,
  prefix = "",
) {
  stream.on("data", (chunk) => appendFileSync(fd, chunk))
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  lines.on("line", (line) => print(prefix + line))
}

/** Escape workflow command data so a multi-line error remains one annotation. */
export function failureAnnotation(title: string, message: string, file: string) {
  const data = (value: string) =>
    value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")
  const property = (value: string) => data(value).replaceAll(":", "%3A").replaceAll(",", "%2C")
  return `::error file=${property(file)},title=${property(title)}::${data(message)}`
}
