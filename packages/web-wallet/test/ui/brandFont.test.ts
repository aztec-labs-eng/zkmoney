import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

describe("the brand font", () => {
  it("is @obsidion/design-core's", () => {
    const shared = createRequire(import.meta.url).resolve(
      "@obsidion/design-core/fonts/Sen-VariableFont.ttf",
    )
    const served = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../public/fonts/Sen-VariableFont.ttf",
    )
    expect(readFileSync(served).equals(readFileSync(shared))).toBe(true)
  })
})
