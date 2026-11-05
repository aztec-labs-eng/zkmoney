// @vitest-environment node
/** The node API key the platform publishes at boot: an empty key is no key. */
import { describe, expect, it } from "vitest"
import { getNodeApiKey, setNodeApiKey } from "../../src/core/nodeApiKey"

describe("setNodeApiKey", () => {
  it("publishes the key every node caller reads, and clears it on an empty or missing key", () => {
    setNodeApiKey("k1")
    expect(getNodeApiKey()).toBe("k1")
    setNodeApiKey("")
    expect(getNodeApiKey()).toBeUndefined()
    setNodeApiKey("k2")
    setNodeApiKey(undefined)
    expect(getNodeApiKey()).toBeUndefined()
  })
})
