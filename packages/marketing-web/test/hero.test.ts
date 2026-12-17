import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const hero = readFileSync(join(root, "src/home/hero/hero.css"), "utf-8")
const desktop = hero.slice(hero.indexOf("@media (min-width: 900px)"))

/** The canvas and portal are the page-wide visual; only the copy and controls sit in a column. */
describe("hero layout", () => {
  it("keeps the desktop stage full bleed instead of capping it to the content column", () => {
    const stage = desktop.match(/\.hero__stage \{[^}]*\}/)?.[0] ?? ""
    expect(stage).toContain("height: 388px")
    expect(stage).not.toContain("width:")
    expect(stage).not.toContain("margin-inline: auto")
  })
})
