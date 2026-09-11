import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { copyFile, mkdir, realpath } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const checkout = await realpath(process.argv[2])
const git = promisify(execFile)
for (const [directory, expected] of [
  [checkout, "972bd9b1c5f6dd9da3240d1d3d7c10143e3e8815"],
  [join(checkout, "vendor/oxide"), "a1294664791d86a3b5b3e9a9da30e4140908cbfd"],
]) {
  const { stdout } = await git("git", ["-C", directory, "rev-parse", "HEAD"])
  if (stdout.trim() !== expected) throw new Error(`Source pin mismatch: ${directory}`)
}
const sdk = join(checkout, "packages/sdk")
await mkdir(join(sdk, ".migration"), { recursive: true })
await mkdir(join(sdk, "test/migration"), { recursive: true })
for (const file of ["frozenRuntime.mjs", "worker.mjs", "vite.config.mjs"]) {
  await copyFile(fileURLToPath(new URL(file, import.meta.url)), join(sdk, ".migration", file))
}
await copyFile(
  fileURLToPath(new URL("fixture.test.ts", import.meta.url)),
  join(sdk, "test/migration/v4-source.test.ts"),
)
console.log(`Installed wallet-owned source adapter and fixture in ${sdk}`)
