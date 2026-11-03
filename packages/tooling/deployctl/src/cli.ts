import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { resolveTarget } from "./target.ts"

const [action, selection, output] = process.argv.slice(2)
if (action !== "resolve" || !selection)
  throw new Error("Usage: cli.ts resolve <target> [output.json]")
const target = resolveTarget(resolve(import.meta.dirname, "../../../.."), selection)
const json = JSON.stringify(target, null, 2) + "\n"
if (output) {
  mkdirSync(dirname(output), { recursive: true })
  // Concurrent deploy tracks resolve the same target; a reader must never see a half-written file.
  writeFileSync(`${output}.${process.pid}`, json)
  renameSync(`${output}.${process.pid}`, output)
} else process.stdout.write(json)
