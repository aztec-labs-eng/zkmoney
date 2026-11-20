import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { redesignIcons, type IconGlyph } from "../core/src/icons.ts"

const ds = dirname(fileURLToPath(import.meta.url))
const drawn: Record<string, { glyph: keyof typeof redesignIcons; drawn: IconGlyph }> = JSON.parse(
  readFileSync(resolve(ds, "assets/tabs/glyphs.json"), "utf8"),
)

test("the tab bar's PNGs are drawn from design-core's glyphs as they are now", () => {
  for (const [name, { glyph, drawn: as }] of Object.entries(drawn)) {
    assert.deepEqual(
      as,
      redesignIcons[glyph],
      `${name}: run \`pnpm tab-icons\` to draw ${glyph} again`,
    )
    for (const scale of ["", "@2x", "@3x"]) {
      assert.ok(existsSync(resolve(ds, `assets/tabs/${name}${scale}.png`)), `${name}${scale}.png`)
    }
  }
})

test("each tab icon is the glyph Icon draws under the same name", () => {
  const source = readFileSync(resolve(ds, "Icon.tsx"), "utf8")
  for (const [name, { glyph }] of Object.entries(drawn)) {
    const entry = source.match(
      new RegExp(`"${name}": redesignIcons(?:\\.([\\w]+)|\\["([\\w-]+)"\\]),`),
    )
    assert.ok(entry, `Icon names no ${name}`)
    assert.equal(
      entry[1] ?? entry[2],
      glyph,
      `${name}: Icon draws another glyph than the tab bar's PNG`,
    )
  }
})

test("the tab bar shows each tab icon the script draws, under its own name", () => {
  const source = readFileSync(resolve(ds, "TabBar.tsx"), "utf8")
  const shown = [...source.matchAll(/"([\w-]+)": require\("\.\/assets\/tabs\/([^"@]+)\.png"\)/g)]
  for (const [, name, file] of shown) assert.equal(file, name)
  assert.deepEqual(shown.map(([, name]) => name).sort(), Object.keys(drawn).sort())
})
