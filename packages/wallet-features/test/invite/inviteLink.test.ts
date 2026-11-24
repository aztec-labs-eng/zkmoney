/** The invite link's host. */
import { describe, expect, it } from "vitest"
import { inviteLink } from "../../src/invite/inviteLink"

describe("inviteLink", () => {
  it("names the invite host beside the wallet's own, and production's anywhere else", () => {
    expect(inviteLink("k7q2m9x", "wallet.staging.zk.money")).toBe("invite.staging.zk.money/k7q2m9x")
    expect(inviteLink("k7q2m9x", "localhost")).toBe("invite.zk.money/k7q2m9x")
  })
})
