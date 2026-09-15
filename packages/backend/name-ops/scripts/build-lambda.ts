import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { build } from "esbuild"

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const stagingDir = resolve(packageDir, ".artifacts/lambda")
const outputZip = resolve(packageDir, ".artifacts/name-ops-lambda.zip")

rmSync(stagingDir, { recursive: true, force: true })
rmSync(outputZip, { force: true })
mkdirSync(stagingDir, { recursive: true })

await build({
  entryPoints: [resolve(packageDir, "src/handler.ts")],
  outfile: resolve(stagingDir, "index.js"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  sourcemap: false,
  minify: false,
  external: ["pg-native"],
})
writeFileSync(resolve(stagingDir, "package.json"), '{"type":"commonjs"}\n')
execFileSync("zip", ["-q", "-X", "-r", outputZip, "."], { cwd: stagingDir })
process.stdout.write(`${outputZip}\n`)
