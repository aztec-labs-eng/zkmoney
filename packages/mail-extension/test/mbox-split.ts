/**
 * Splits a Google Takeout .mbox into one .eml per message.
 *
 * mbox stores messages escaped: a body line beginning `From ` is written `>From `. Splitting without
 * undoing that leaves a body that no longer hashes to its bh=, which would show up in the
 * measurement as a DKIM failure that never happened in transit.
 *
 * Usage:
 *   node test/mbox-split.ts <file.mbox> <out-dir> [--limit n]
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fromOctets, toOctets } from "./lib/message.ts"

function splitMbox(raw: string): string[] {
  const lines = raw.split(/\r?\n/)
  const messages: string[] = []
  let current: string[] | null = null
  for (const [i, line] of lines.entries()) {
    const isSeparator = /^From \S/.test(line) && (i === 0 || lines[i - 1] === "")
    if (isSeparator) {
      if (current) messages.push(current.join("\r\n"))
      current = []
      continue
    }
    current?.push(line.replace(/^>(>*From )/, "$1"))
  }
  if (current) messages.push(current.join("\r\n"))
  return messages.map((m) => m.replace(/(\r\n)+$/, "") + "\r\n").filter((m) => m.trim() !== "")
}

const [, , source, outDir] = process.argv
if (!source || !outDir) {
  console.error("usage: node test/mbox-split.ts <file.mbox> <out-dir> [--limit n]")
  process.exit(2)
}

const limitIndex = process.argv.indexOf("--limit")
const limit = limitIndex === -1 ? Infinity : Number(process.argv[limitIndex + 1])

mkdirSync(outDir, { recursive: true })
const messages = splitMbox(toOctets(readFileSync(source))).slice(0, limit)
for (const [i, message] of messages.entries()) {
  writeFileSync(join(outDir, `${String(i).padStart(5, "0")}.eml`), fromOctets(message))
}
console.log(`${messages.length} message(s) written to ${outDir}`)
