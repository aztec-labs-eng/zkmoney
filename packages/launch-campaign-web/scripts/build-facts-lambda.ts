import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"

const root = resolve(fileURLToPath(new URL(".", import.meta.url)), "..")
const outDir = join(root, "dist-lambda", "facts")
const zipPath = join(root, "dist-lambda", "facts-lambda.zip")
rmSync(outDir, { recursive: true, force: true })
rmSync(zipPath, { force: true })
mkdirSync(outDir, { recursive: true })
await build({
  entryPoints: [join(root, "src/api/aws/facts-worker.ts")],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  external: ["pg-native"],
  outfile: join(outDir, "index.js"),
  logLevel: "info",
})
writeFileSync(join(outDir, "package.json"), '{ "type": "commonjs" }\n')
execFileSync("zip", ["-q", "-X", "-r", zipPath, "."], { cwd: outDir })
console.log(`built ${zipPath}`)
