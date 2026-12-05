// @vitest-environment node
import { describe, expect, it } from "vitest"
import { REAUTHORIZE_SECONDS, selectCredential } from "../../src/verified/credential"

const NOW = 1_800_000_000

describe("selectCredential", () => {
  it.each([
    ["none held", null, { kind: "none" }],
    ["an expired one", NOW, { kind: "none" }],
    ["one ending before an authorization would", NOW + REAUTHORIZE_SECONDS - 1, { kind: "renew" }],
    ["one that covers an authorization", NOW + REAUTHORIZE_SECONDS, { kind: "valid" }],
  ])("asks for a scan by the credential's expiry: %s", (_, validUntil, standing) => {
    const held = validUntil === null ? null : { validUntil }
    expect(selectCredential(held, NOW)).toMatchObject(standing)
  })
})
