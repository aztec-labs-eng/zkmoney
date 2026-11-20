import assert from "node:assert/strict"
import { test } from "node:test"
import { iconAliases, icons, phoneIcons, redesignIcons, resolveIconName } from "../src/icons.ts"

test("a glyph sets paths or shapes, on a four-number view box", () => {
  for (const [name, glyph] of [
    ...Object.entries(icons),
    ...Object.entries(phoneIcons),
    ...Object.entries(redesignIcons),
  ]) {
    assert.ok("paths" in glyph !== "shapes" in glyph, name)
    if ("viewBox" in glyph) assert.match(glyph.viewBox, /^-?[\d.]+ -?[\d.]+ [\d.]+ [\d.]+$/, name)
    if ("paths" in glyph) for (const d of glyph.paths) assert.match(d, /^M/i, name)
  }
})

test("every alias names a glyph", () => {
  for (const [alias, name] of Object.entries(iconAliases)) {
    assert.ok(name in icons, `${alias} -> ${name}`)
    assert.equal(resolveIconName(alias), name)
  }
  assert.equal(resolveIconName("toString"), undefined)
})
