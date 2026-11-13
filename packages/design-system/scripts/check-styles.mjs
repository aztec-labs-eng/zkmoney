import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { transformWithEsbuild } from "vite"

/* Fails on a stylesheet that does not parse cleanly: an unclosed block or comment, any other
   parse warning from esbuild's CSS parser (Vite's own), or a leftover merge conflict marker. With
   no arguments it checks every stylesheet under the directories the build concatenates, and fails
   when that set differs from the build's `cat` list. */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const { scripts } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"))
const shipped =
  scripts.build
    .match(/\bcat\s+([^>]+)>/)?.[1]
    .trim()
    .split(/\s+/) ?? []
let failed = false
let files = process.argv.slice(2)
if (!files.length) {
  if (!shipped.length) {
    console.error("package.json build: no `cat <stylesheets> >` list found")
    process.exit(1)
  }
  const dirs = [...new Set(shipped.map((file) => path.dirname(file)))]
  const found = []
  for (const dir of dirs) {
    for (const entry of await readdir(path.join(root, dir), { recursive: true })) {
      if (entry.endsWith(".css")) found.push(path.join(dir, entry))
    }
  }
  for (const file of found.filter((file) => !shipped.includes(file))) {
    console.error(`${file}: not in the build's cat list, so it would not ship`)
    failed = true
  }
  for (const file of shipped.filter((file) => !found.includes(file))) {
    console.error(`${file}: in the build's cat list but not found`)
    failed = true
  }
  files = found.map((file) => path.join(root, file))
}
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
