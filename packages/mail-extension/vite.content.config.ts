import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))

/**
 * The content scripts, built one per invocation.
 *
 * A separate config because MV3 content scripts are CLASSIC scripts: no imports, no exports, one
 * self-contained file. Rollup's `iife` format takes exactly one entry, so `--mode` picks it and the
 * build script runs this twice. `emptyOutDir` is off so neither run wipes the main build.
 */
const ENTRIES: Record<string, string> = {
  pageBridge: "src/gmail/pageBridge.ts",
  gmail: "src/gmail/content.ts",
  inThread: "src/gmail/inThread.ts",
}

export default defineConfig(({ mode }) => {
  const entry = ENTRIES[mode]
  if (!entry) throw new Error(`--mode must be one of ${Object.keys(ENTRIES).join(", ")}`)

  return {
    publicDir: false,
    build: {
      outDir: at("dist"),
      emptyOutDir: false,
      target: "esnext",
      sourcemap: true,
      modulePreload: false,
      rollupOptions: {
        input: at(entry),
        output: {
          format: "iife",
          entryFileNames: `content/${mode}.js`,
        },
      },
    },
  }
})
