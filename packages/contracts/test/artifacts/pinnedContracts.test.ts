import { basename } from "node:path"
import { describe, expect, it } from "vitest"

import { compilablePackages } from "../../scripts/noir-source.mjs"
import { readPins, verify } from "../../scripts/pinned-contracts.mjs"

describe("pinned contracts", () => {
  it("pins every Noir package the wallet builds", () => {
    expect(Object.keys(readPins()).sort()).toEqual(
      compilablePackages()
        .map((p: string) => basename(p))
        .sort(),
    )
  })

  it("matches its sources, bytes and class ids", async () => {
    await expect(verify()).resolves.toBeUndefined()
  }, 120_000)
})
