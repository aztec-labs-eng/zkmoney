import { beforeEach, describe, expect, it } from "vitest"
import {
  NAME_GRANT_STASH_KEY,
  getNameGrant,
  stashInboundNameGrant,
} from "../src/features/onboarding/nameGrant"

describe("name grant stash", () => {
  beforeEach(() => {
    window.sessionStorage.removeItem(NAME_GRANT_STASH_KEY)
    window.history.replaceState(null, "", "/")
  })

  it("moves a route-bound grant out of the URL and retains it across navigation", () => {
    const state = { preserved: true }
    window.history.replaceState(state, "", "/claim/Alice?grant=secret-token&entry=passkey#details")

    stashInboundNameGrant("alice")

    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(
      "/claim/Alice?entry=passkey#details",
    )
    expect(window.history.state).toEqual(state)
    expect(JSON.parse(window.sessionStorage.getItem(NAME_GRANT_STASH_KEY) ?? "null")).toEqual({
      handle: "alice",
      token: "secret-token",
    })
    expect(getNameGrant("alice")).toBe("secret-token")

    window.history.replaceState(null, "", "/claim/alice")
    expect(getNameGrant("alice")).toBe("secret-token")
    expect(getNameGrant("bob")).toBeUndefined()
  })
})
