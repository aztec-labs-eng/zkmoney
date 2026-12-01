import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { cp, rm, stat, writeFile } from "node:fs/promises"
import { execFileSync } from "node:child_process"
const root = new URL("../", import.meta.url)
const output = new URL("lambda/", root)
await rm(output, { recursive: true, force: true })
await build({
  entryPoints: [fileURLToPath(new URL("aws/index.ts", root))],
  outfile: fileURLToPath(new URL("api/_lib/index.mjs", output)),
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; var require = __createRequire(import.meta.url);',
  },
})
await cp(new URL("dist/", root), new URL("public/", output), { recursive: true })
await cp(new URL("config.json", root), new URL("config.json", output))
await writeFile(new URL("index.mjs", output), 'export { handler } from "./api/_lib/index.mjs"\n')
const zip = new URL("faucet.zip", root)
await rm(zip, { force: true })
execFileSync("zip", ["-qr", fileURLToPath(zip), "."], { cwd: output })
if ((await stat(zip)).size > 50 * 1024 * 1024) throw new Error("Lambda ZIP exceeds 50 MiB")
