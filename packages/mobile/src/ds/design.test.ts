import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { components } from "./core/components.ts"
import { staticFonts } from "./core/fonts.ts"

const ds = dirname(fileURLToPath(import.meta.url))
const app = resolve(ds, "../..")
const source = resolve(app, "../design/core")
const sync = "run `pnpm design:sync` and commit what it copies"

test("src/ds/core is @obsidion/design-core's source", () => {
  const files = readdirSync(resolve(source, "src"))
  assert.deepEqual(readdirSync(resolve(ds, "core")), files, sync)
  for (const file of files) {
    const copy = readFileSync(resolve(ds, "core", file), "utf8")
    assert.equal(copy, readFileSync(resolve(source, "src", file), "utf8"), `${file}: ${sync}`)
  }
})

test("the app bundles design-core's Sen", () => {
  for (const { file } of Object.values(staticFonts)) {
    const bundled = readFileSync(resolve(app, "assets/fonts", file))
    assert.ok(bundled.equals(readFileSync(resolve(source, "fonts", file))), `${file}: ${sync}`)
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
