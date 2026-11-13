import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { transformWithEsbuild } from "vite"

/* Fails on a stylesheet that does not parse cleanly: an unclosed block or comment, any other
   parse warning from esbuild's CSS parser (Vite's own), or a leftover merge conflict marker. */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const files =
  process.argv.length > 2
    ? process.argv.slice(2)
    : ["src/styles/styles.css", "src/styles/cards-modals.css"].map((file) => path.join(root, file))
let failed = false
for (const file of files) {
  const css = await readFile(file, "utf8")
  const marker = css.split("\n").findIndex((line) => /^(<{7}|={7}|>{7})( |$)/.test(line))
  if (marker >= 0) {
    console.error(`${file}:${marker + 1}: leftover merge conflict marker`)
    failed = true
    continue
  }
  try {
    const { warnings } = await transformWithEsbuild(css, file, {
      loader: "css",
      logLevel: "silent",
    })
    for (const warning of warnings) {
      console.error(`${file}:${warning.location?.line ?? "?"}: ${warning.text}`)
      failed = true
    }
  } catch (error) {
    console.error(error.message)
    failed = true
  }
}
if (failed) process.exit(1)
