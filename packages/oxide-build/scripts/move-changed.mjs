import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs"
import { resolve } from "node:path"

// Moves into `to` each file of `from` that `to` lacks or holds with other bytes. A dev server or a
// test may be reading `to`: a current file keeps its mtime, and a rename replaces a file whole.
export function moveChanged(from, to) {
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = resolve(from, entry.name)
    const target = resolve(to, entry.name)
    if (entry.isDirectory()) moveChanged(source, target)
    else if (!existsSync(target) || !readFileSync(source).equals(readFileSync(target)))
      renameSync(source, target)
  }
}
