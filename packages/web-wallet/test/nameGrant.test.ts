import { afterEach, describe, expect, it } from "vitest"
import {
  clearNameGrant,
  nameGrantToken,
  stashInboundNameGrant,
} from "../src/features/onboarding/nameGrant"

describe("inbound name grant", () => {
  afterEach(() => {
    clearNameGrant()
    window.history.replaceState(null, "", "/")
  })

  it("removes the bearer token from the URL and scopes it to the claim handle", () => {
    window.history.replaceState(null, "", "/claim/Taga?grant=grant-token")
    stashInboundNameGrant()

    expect(window.location.search).toBe("")
    expect(nameGrantToken("taga")).toBe("grant-token")
    expect(nameGrantToken("tagb")).toBeUndefined()
    expect(sessionStorage.getItem("obsidion.name-grant-handle")).toBe("taga")
  })
})
