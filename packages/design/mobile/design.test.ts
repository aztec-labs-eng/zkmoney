import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { components } from "../core/src/components.ts"
import { staticFonts } from "../core/src/fonts.ts"

const ds = dirname(fileURLToPath(import.meta.url))
const app = resolve(ds, "../../mobile")

test("the app embeds the static Sen fonts that design-core names", () => {
  const config = JSON.parse(readFileSync(resolve(app, "app.json"), "utf8"))
  const plugin = config.expo.plugins.find((entry: unknown) => Array.isArray(entry) && entry[0] === "expo-font")
  const embedded = plugin[1].fonts.map((font: string) => resolve(app, font))
  const named = Object.values(staticFonts).map(({ file }) => resolve(ds, "../core/fonts", file))
  assert.deepEqual(embedded.sort(), named.sort())
})

test("the design system asks for the versions the app pins, so the app bundles one copy of each", () => {
  const own = JSON.parse(readFileSync(resolve(ds, "package.json"), "utf8"))
  const pinned = JSON.parse(readFileSync(resolve(app, "package.json"), "utf8"))
  const pins: Record<string, string> = { ...pinned.dependencies, ...pinned.devDependencies }
  for (const [name, range] of Object.entries({ ...own.peerDependencies, ...own.devDependencies })) {
    assert.equal(range, pins[name], `${name}: take the app's version`)
  }
})

test("ds exports the components the inventory gives the app, and no others", () => {
  const index = readFileSync(resolve(ds, "index.ts"), "utf8")
  const exported = [...index.matchAll(/^export \{([^}]*)\}/gm)]
    .flatMap(([, names = ""]) => names.split(",").map((name) => name.trim()))
    .filter((name) => /^[A-Z][a-z]/.test(name))
  const listed = Object.values(components).flatMap((entry) =>
    "native" in entry ? [entry.native] : [],
  )
  assert.deepEqual(exported.sort(), listed.sort())
})
