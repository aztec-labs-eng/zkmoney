// The bridge page must carry everything it needs: a gated tier exempts only /bridge.html from
// basic auth, and a frame cannot answer a 401 for a chunk. Fails the build when the page still
// refers to anything outside itself.
import { readFileSync } from "node:fs"

const path = new URL("../dist/bridge.html", import.meta.url)
const html = readFileSync(path, "utf8")

const offenders = [
  [/\ssrc=/, "an external src="],
  [/\/assets\//, "an /assets/ reference"],
  [/\bimport\s*(\(|["'{*])/, "an import"],
  [/<link\s/, "a <link>"],
]
const found = offenders.filter(([pattern]) => pattern.test(html)).map(([, what]) => what)
if (!/<script type="module">/.test(html)) found.push("no inlined script")
if (found.length) {
  console.error(`dist/bridge.html is not self-contained: ${found.join(", ")}`)
  process.exit(1)
}
console.log(`dist/bridge.html is self-contained (${html.length} bytes)`)
