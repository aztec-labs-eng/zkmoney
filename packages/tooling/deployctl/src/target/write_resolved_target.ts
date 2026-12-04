import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { resolveTarget } from "./resolve_target.ts"

const [selection, output] = process.argv.slice(2)
if (!selection) throw new Error("Usage: write_resolved_target.ts <target> [output.json]")
const target = resolveTarget(resolve(import.meta.dirname, "../../../../.."), selection)
const json = JSON.stringify(target, null, 2) + "\n"
if (output) {
  mkdirSync(dirname(output), { recursive: true })
  // Concurrent deploy tracks resolve the same target; a reader must never see a half-written file.
  writeFileSync(`${output}.${process.pid}`, json)
  renameSync(`${output}.${process.pid}`, output)
} else process.stdout.write(json)
