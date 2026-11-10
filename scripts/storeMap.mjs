// Reads the wallet's legacy stores at a git revision, for `store-map.mjs`. The scan itself is
// lint-config's (`local/legacy-store`).
import { execFileSync } from "node:child_process"
import { isWalletSource, storeChannels } from "../packages/lint-config/legacyStores.mjs"

// Paths are the repository's, wherever the caller runs.
let root
const git = (args, input) => {
  root ??= execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim()
  return execFileSync("git", args, { cwd: root, input, maxBuffer: 1 << 29 })
}

/** The text of each file at `rev` that `keep` selects, read in one `git cat-file --batch`. */
export function readTree(rev, keep) {
  const files = git(["ls-tree", "-r", "--name-only", rev])
    .toString("utf8")
    .split("\n")
    .filter((f) => f && keep(f))
  const texts = new Map()
  if (files.length === 0) return texts
  const out = git(["cat-file", "--batch"], files.map((f) => `${rev}:${f}`).join("\n") + "\n")
  let at = 0
  for (const f of files) {
    const eol = out.indexOf(10, at)
    const size = Number(out.subarray(at, eol).toString().split(" ")[2])
    texts.set(f, out.subarray(eol + 1, eol + 1 + size).toString("utf8"))
    at = eol + 1 + size + 1
  }
  return texts
}

/** Each legacy store at `rev` with its channels, by path. */
export function storeMap(rev, texts = readTree(rev, isWalletSource)) {
  const stores = new Map()
  for (const [file, text] of texts) {
    const channels = storeChannels(file, text)
    if (channels.length > 0) stores.set(file, channels)
  }
  return stores
}
