import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { staticFonts } from "../../design/core/src/fonts.ts"

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const design = resolve(app, "../design")

test("the app embeds the static Sen fonts that design-core names", () => {
  const config = JSON.parse(readFileSync(resolve(app, "app.json"), "utf8"))
  const plugin = config.expo.plugins.find((entry: unknown) => Array.isArray(entry) && entry[0] === "expo-font")
  const embedded = plugin[1].fonts.map((font: string) => resolve(app, font))
  const named = Object.values(staticFonts).map(({ file }) => resolve(design, "core/fonts", file))
  assert.deepEqual(embedded.sort(), named.sort())
})

test("the design system typechecks against the versions the app ships", () => {
  const ds = JSON.parse(readFileSync(resolve(design, "mobile/package.json"), "utf8"))
  const own = JSON.parse(readFileSync(resolve(app, "package.json"), "utf8"))
  const shipped: Record<string, string> = { ...own.dependencies, ...own.devDependencies }
  for (const [name, range] of Object.entries({ ...ds.peerDependencies, ...ds.devDependencies })) {
    assert.equal(range, shipped[name], `${name}: give @obsidion/mobile-ds the app's version`)
  }
})
