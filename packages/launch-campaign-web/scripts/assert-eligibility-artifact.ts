// `pnpm assert:eligibility-artifact [dist]`: a finished build ships the leaf hashes of the REAL
// anchor, at the path the client asks for, one 32-byte hash per committed leaf. A build that wrote
// the sample tree, or none, fails here instead of at the first verify attempt in production.

import { statSync } from "node:fs"
import { join, resolve } from "node:path"
import { ELIGIBILITY_ANCHORS, rootHex } from "../lib/eligibility/anchor"
import { FIELD_BYTES, treeArtifactPath } from "../lib/eligibility/wire"

const dist = resolve(process.argv[2] ?? "dist")
const anchor = ELIGIBILITY_ANCHORS.real
const root = rootHex(anchor.root)
const file = join(dist, treeArtifactPath(root))
const expected = anchor.leafCount * FIELD_BYTES

let size: number | undefined
try {
  size = statSync(file).size
} catch {
  console.error(`${file} is missing: the build did not ship the real eligibility tree ${root}`)
  process.exit(1)
}
if (size !== expected) {
  console.error(`${file} is ${size} bytes, expected ${expected} (${anchor.leafCount} leaves)`)
  process.exit(1)
}
console.log(`eligibility artifact: real tree ${root} shipped, ${anchor.leafCount} leaves`)
