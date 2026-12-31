#!/usr/bin/env node
// Draws the tab bar's glyphs from design-core as the PNGs the native tab bar shows, at 1x, 2x and 3x, and records
// each glyph as drawn, so tabIcons.test.ts fails when design-core changes one. Run it with `pnpm tab-icons`.
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { redesignIcons } from "../../core/src/icons.ts"

/** Each tab icon by the name the app's screens use, and the glyph it is drawn from, as Icon draws it. */
const glyphs = {
  "home": "house",
  "wallet": "wallet",
  "chart-line-up": "chart-line-up",
  "coins": "coins",
  "history-clock": "clock-counter-clockwise",
}
/** The icon's size in points, which both platforms' tab bars draw it at. */
const SIZE = 24
const RENDERER = "@resvg/resvg-js-cli@2.6.2-beta.1"

const out = resolve(dirname(fileURLToPath(import.meta.url)), "../assets/tabs")
mkdirSync(out, { recursive: true })
const drawn = {}
for (const [name, glyphName] of Object.entries(glyphs)) {
  const glyph = redesignIcons[glyphName]
  if (!glyph?.paths || glyph.shapes || glyph.stroke)
    throw new Error(`${glyphName} is not a filled glyph`)
  const rule = glyph.evenodd ? ' fill-rule="evenodd"' : ""
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${
    glyph.viewBox ?? "0 0 24 24"
  }">${glyph.paths.map((d) => `<path${rule} d="${d}"/>`).join("")}</svg>`
  for (const scale of [1, 2, 3]) {
    const file = resolve(out, `${name}${scale === 1 ? "" : `@${scale}x`}.png`)
    execFileSync(
      "npx",
      ["--yes", RENDERER, "--no-system-font", "--fit-width", String(SIZE * scale), "-", file],
      {
        input: svg,
        stdio: ["pipe", "inherit", "inherit"],
      },
    )
  }
  drawn[name] = { glyph: glyphName, drawn: glyph }
}
writeFileSync(resolve(out, "glyphs.json"), `${JSON.stringify(drawn, null, 2)}\n`)
console.log(`Drew ${Object.keys(glyphs).join(", ")} into ${out}`)
