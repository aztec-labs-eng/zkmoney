import { readFileSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { components } from "@obsidion/design-core/components"
import * as ds from "../src/index"
import { stylesheet, writeTokens } from "../scripts/tokens"

const here = dirname(fileURLToPath(import.meta.url))
const styles = join(here, "../src/styles")

describe("@obsidion/design-core on the web", () => {
  it("writes styles.css's token rules and type classes", () => {
    const source = readFileSync(stylesheet, "utf8")
    // On a difference, run `pnpm --filter @obsidion/web-ds tokens:write` and commit styles.css.
    expect(writeTokens(source)).toBe(source)
  })

  it("is the only place a stylesheet declares a token", () => {
    const rules = readdirSync(styles)
      .filter((file) => file.endsWith(".css"))
      .flatMap((file) =>
        readFileSync(join(styles, file), "utf8")
          .split("\n")
          .filter((line) => /^:root(\[data-theme="[a-z]+"\])? \{$/.test(line))
          .map((line) => `${file}: ${line}`),
      )
    expect(rules).toEqual(["styles.css: :root {", 'styles.css: :root[data-theme="light"] {'])
  })

  it("serves its brand font", () => {
    const shared = createRequire(import.meta.url).resolve(
      "@obsidion/design-core/fonts/Sen-VariableFont.ttf",
    )
    const served = join(here, "../fonts/Sen-VariableFont.ttf")
    expect(readFileSync(served).equals(readFileSync(shared))).toBe(true)
  })

  it("exports the components the inventory gives the web, and no others", () => {
    const exported = Object.keys(ds).filter((name) => /^[A-Z][a-z]/.test(name))
    const listed = Object.values(components).flatMap((entry) => ("web" in entry ? [entry.web] : []))
    expect(exported.sort()).toEqual(listed.sort())
  })
})
