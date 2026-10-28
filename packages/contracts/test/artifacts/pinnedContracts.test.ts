import { describe, expect, it } from "vitest"

import { readPins, verify } from "../../scripts/pinned-contracts.mjs"

// The pinned artifacts are what CI, deploys and bootstrap ship. This checks them from the committed
// bytes alone: each package's source still matches its pin, and each artifact still derives the
// class id pins.json records.
describe("pinned contracts", () => {
  it("pins the contracts a chain runs", () => {
    expect(Object.keys(readPins()).sort()).toEqual([
      "alpha_account",
      "broadcaster_contract",
      "claim_fpc",
      "link_locator",
      "oidc_key_registry",
      "oxide_token_contract",
      "password_fpc",
      "paylink_direct",
      "paylink_email",
      "sponsor_fpc",
    ])
  })

  it("matches its sources, bytes and class ids", async () => {
    await expect(verify()).resolves.toBeUndefined()
  }, 120_000)
})
