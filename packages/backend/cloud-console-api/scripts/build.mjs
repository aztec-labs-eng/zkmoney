import { build } from "esbuild"
import { mkdir, writeFile } from "node:fs/promises"

await mkdir("dist", { recursive: true })
const result = await build({
  entryPoints: ["app.ts"],
  outfile: "dist/app.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["pg-native"],
  banner: {
    js: 'import { createRequire as consoleCreateRequire } from "node:module"; const require = consoleCreateRequire(import.meta.url);',
  },
  metafile: true,
})
await writeFile("dist/metafile.json", JSON.stringify(result.metafile))
