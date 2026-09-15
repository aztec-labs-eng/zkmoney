/**
 * The whole triage over the local corpus, by index only: what every lane would do with each
 * document, without proving any of it. The corpus is gitignored and read in place; nothing but an
 * index, a size and the triage's own words is printed.
 *
 *     pnpm exec tsx test/objects/triage.ts [corpus directory]
 */

import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { verifyMessage, type Canonicalization } from "@obsidion/mail-core"
import { canonicaliseBody } from "@obsidion/mail-core/node"

import { attachedPdfMessage } from "../e2e/message"
import { triageProvability } from "../../src/prove/provability"

const dir = process.argv[2] ?? fileURLToPath(new URL("../corpus/invoices", import.meta.url))
const files = readdirSync(dir)
  .filter((f) => f.toLowerCase().endsWith(".pdf"))
  .sort()

function headerBlock(raw: Uint8Array): string {
  const text = Buffer.from(raw).toString("latin1")
  const split = /\r?\n\r?\n/.exec(text)
  return split ? text.slice(0, split.index) : text
}

for (const [index, file] of files.entries()) {
  const path = join(dir, file)
  const size = readFileSync(path).length
  const message = attachedPdfMessage(path)
  const verification = await verifyMessage(message.raw, { lookupKey: message.lookupKey! })
  const winner = verification.signatures.find((s) => s.outcome === verification.outcome)
  const mode = (winner?.tags?.canonicalization?.split("/")[1] ?? "simple") as Canonicalization
  const out = await triageProvability({
    aligned: verification.outcome === "verified-and-aligned",
    headers: headerBlock(message.raw),
    signedBody: verification.signedBody,
    canonicalization: mode,
    signingKey: verification.preimage?.publicKey ?? null,
    signedHeader: verification.preimage?.header,
  })
  console.log(`${index}\t${size} B\t${out.level}`)
  for (const reason of out.reasons) console.log(`\t\t${reason}`)
}
