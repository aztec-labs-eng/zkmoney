/** The v5Snapshot feature's payload. */
import { describe, expect, it } from "vitest"
import { parseFeaturesDocument, parseServedFeatures } from "../../src/index.js"

const EXPECTED = { profileId: "mock-v1", network: "testnet" } as const
const doc = (v5Snapshot: unknown) => ({ schemaVersion: "1", ...EXPECTED, features: { v5Snapshot } })

describe("the v5Snapshot feature", () => {
  it("reads the snapshot node URL", () => {
    const { v5Snapshot } = parseFeaturesDocument(
      doc({ nodeUrl: "https://snapshot.mock.example" }),
    ).features
    expect(v5Snapshot?.nodeUrl).toBe("https://snapshot.mock.example")
  })

  it.each<[string, unknown]>([
    ["no node URL", {}],
    ["a node URL that is not a URL", { nodeUrl: "snapshot" }],
    ["a non-http node URL", { nodeUrl: "ftp://snapshot.mock.example" }],
    ["an http node URL off sandbox", { nodeUrl: "http://snapshot.mock.example" }],
  ])("is off for %s", (_, entry) => {
    expect(() => parseFeaturesDocument(doc(entry))).toThrow(/v5Snapshot/)
    const served = parseServedFeatures(doc(entry), { expected: EXPECTED })
    expect(served.features.v5Snapshot).toBeUndefined()
    expect(served.rejected.map((r) => r.id)).toEqual(["v5Snapshot"])
  })
})
