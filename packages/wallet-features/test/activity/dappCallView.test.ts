// @vitest-environment node
import { describe, expect, it } from "vitest"
import { dappCallNames, dappSite } from "../../src/activity/dappCallView"

describe("dappSite", () => {
  it("names the site by its host, port included, and keeps an unparsable origin", () => {
    expect(dappSite("https://app.example:8443")).toBe("app.example:8443")
    const unparsable = "not a url"
    expect(dappSite(unparsable)).toBe(unparsable)
  })
})

describe("dappCallNames", () => {
  it("names a single call by its function", () => {
    expect(dappCallNames([{ contract: "0x1", functionName: "swap" }])).toBe("swap")
  })
})
