import { mkdirSync, renameSync, rmSync, writeFileSync } from "fs"
import { dirname } from "path"

/** Writes `content` to `path` through a rename, so a reader never sees a partial file. */
export function atomicWrite(path: string, content: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, content, { mode })
    renameSync(tmp, path)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}
