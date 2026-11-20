/** The v5Snapshot feature's payload. */
import { describe, expect, it } from "vitest"
import { parseFeaturesDocument } from "../../src/index.js"

describe("the v5Snapshot feature", () => {
  it("reads the snapshot node URL", () => {
    const { v5Snapshot } = parseFeaturesDocument({
      schemaVersion: "1",
      profileId: "mock-v1",
      network: "testnet",
      features: { v5Snapshot: { nodeUrl: "https://snapshot.mock.example" } },
    }).features
    expect(v5Snapshot?.nodeUrl).toBe("https://snapshot.mock.example")
  })
})
