// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { tagInviteUrl } from "../src/invites"

describe("tagInviteUrl", () => {
  it("rewrites a campaign-host link to the public invite domain", () => {
    expect(tagInviteUrl("https://launch.staging.zk.money/invite/xcwwkq2", "goose")).toBe(
      "https://invite.staging.zk.money/goose",
    )
    expect(tagInviteUrl("https://launch.zk.money/invite/xcwwkq2", "goose")).toBe(
      "https://invite.zk.money/goose",
    )
  })

  it("keeps a dedicated invite domain, swapping only the code", () => {
    expect(tagInviteUrl("https://invite.zk.money/xcwwkq2", "goose")).toBe(
      "https://invite.zk.money/goose",
    )
  })

  it("keeps localhost's /invite path for a local pair", () => {
    expect(tagInviteUrl("http://localhost:3000/invite/xcwwkq2", "goose")).toBe(
      "http://localhost:3000/invite/goose",
    )
  })

  it("URL-encodes the handle", () => {
    expect(tagInviteUrl("https://launch.staging.zk.money/invite/xcwwkq2", "a b")).toBe(
      "https://invite.staging.zk.money/a%20b",
    )
  })
})
