// @vitest-environment node
/**
 * NFR 39 (wallet load): card screens and their code load only when the user opens the card tab. No file outside the
 * card UI may import it statically; the app shell reaches it only through a dynamic `import()`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, expect, it } from "vitest"

const SRC = join(__dirname, "../../src")
const CARD_DIR = join(SRC, "ui/card")

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(name) ? [p] : []
  })
}

describe("card code loads lazily", () => {
  it("has no static import of the card UI outside it", () => {
    const offenders = files(SRC)
      .filter((f) => !f.startsWith(CARD_DIR))
      .filter((f) => /^\s*import[^(]*from\s+["'][^"']*ui\/card\//m.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f))
    expect(offenders).toEqual([])
  })
  it("reaches the card screen through a dynamic import in the app shell", () => {
    expect(readFileSync(join(SRC, "App.tsx"), "utf8")).toMatch(
      /lazy\(\s*\(\)\s*=>\s*import\(["']\.\/ui\/card\//,
    )
  })
})
