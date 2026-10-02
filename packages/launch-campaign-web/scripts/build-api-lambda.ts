// `pnpm build:api-lambda`: bundles the API Lambda (src/api/lambda.ts) into
// dist-lambda/api-lambda.zip for iac/launch-campaign/api.tf. Besides the esbuild bundle, the zip
// carries the runtime assets the bundle can't: bb.js's wasm (read at the BB_WASM_PATH the Lambda
// bootstrap sets) and the OG card's background, font and renderer wasm (read via the cwd root in
// og-card.ts).
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { OG_CARD_ASSETS } from "../src/api/og-card"

const root = resolve(fileURLToPath(new URL(".", import.meta.url)), "..")
const outDir = join(root, "dist-lambda", "api")
const zipPath = join(root, "dist-lambda", "api-lambda.zip")

rmSync(outDir, { recursive: true, force: true })
rmSync(zipPath, { force: true })
mkdirSync(outDir, { recursive: true })

await build({
  entryPoints: {
    index: join(root, "src/api/lambda.ts"),
    authorizer: join(root, "src/api/authorizer.ts"),
  },
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  external: ["pg-native"],
  outdir: outDir,
  logLevel: "info",
})

// The bundle is CJS; pin the module type so the repo's "type": "module" can't leak in when the
// bundle is executed in-tree (smoke tests).
writeFileSync(join(outDir, "package.json"), `{ "type": "commonjs" }\n`)

const require = createRequire(join(root, "package.json"))
const bbEntry = require.resolve("@aztec/bb.js")
const wasmName = "barretenberg-threads.wasm.gz"
const bbWasm = join(bbEntry, "../../node/barretenberg_wasm", wasmName)
cpSync(bbWasm, join(outDir, wasmName))
for (const asset of Object.values(OG_CARD_ASSETS)) cpSync(join(root, asset), join(outDir, asset))
// The db-migrate invoke task reads these off disk (migrate.ts cwd candidate).
cpSync(join(root, "migrations/postgres"), join(outDir, "migrations/postgres"), { recursive: true })

execFileSync("zip", ["-q", "-X", "-r", zipPath, "."], { cwd: outDir })
console.log(`built ${zipPath}`)
