/** The wrapped feature: on when the served document holds it, off when it does not. */
import { describe, expect, it } from "vitest"
import { parseServedFeatures } from "../../src/index.js"

const expected = { profileId: "mock-v1", network: "testnet" } as const
const served = (features: Record<string, unknown>) =>
  parseServedFeatures({ schemaVersion: "1", ...expected, features }, { expected }).features

describe("the wrapped feature", () => {
  it("is on when the document holds it", () => {
    expect(served({ wrapped: {} }).wrapped).toBeDefined()
  })

  it("is off when the document leaves it out", () => {
    expect(served({}).wrapped).toBeUndefined()
  })
})
