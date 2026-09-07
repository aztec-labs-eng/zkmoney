import { execFileSync } from "node:child_process"
import { mkdir, realpath, writeFile } from "node:fs/promises"
import path from "node:path"
import { requireThat } from "./io.mjs"

// Aggregate emission is separate so frozen manifest/receipt serialization stays unchanged.
export async function writeAggregateJson(file, result) {
  requireThat(path.isAbsolute(file), "Output must be an absolute path under /tmp")
  let ancestor = path.dirname(file)
  for (;;) {
    try { ancestor = await realpath(ancestor); break }
    catch (error) {
      if (error.code !== "ENOENT") throw error
      ancestor = path.dirname(ancestor)
    }
  }
  requireThat(ancestor === "/tmp" || ancestor.startsWith("/tmp/"), "Audit output must be under /tmp")
  let inRepo = false
  try { execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: ancestor, stdio: "ignore" }); inRepo = true } catch {}
  requireThat(!inRepo, "Audit output must be outside a repository")
  await mkdir(path.dirname(file), { recursive: true })
  const parent = await realpath(path.dirname(file))
  requireThat(parent === ancestor || parent.startsWith(`${ancestor}${path.sep}`), "Output parent changed while creating directories")
  await writeFile(path.join(parent, path.basename(file)), `${JSON.stringify(result)}\n`, { flag: "wx" })
}
