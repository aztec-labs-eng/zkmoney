// @vitest-environment node
import { describe, expect, it } from "vitest"
import { selectCredential, verifiedDeadline } from "../../src/verified/credential"

const NOW = 1_800_000_000
/** The deadline an authorization made now gets: 7 to 8 days away. */
const DEADLINE = verifiedDeadline(NOW * 1000)

describe("selectCredential", () => {
  it.each([
    ["none held", null, { kind: "none" }],
    ["an expired one", NOW, { kind: "none" }],
    ["one ending before an authorization made now would", DEADLINE - 1, { kind: "renew" }],
    ["one that covers an authorization made now", DEADLINE, { kind: "valid" }],
  ])("asks for a scan by the credential's expiry: %s", (_, validUntil, standing) => {
    const held = validUntil === null ? null : { validUntil }
    expect(selectCredential(held, NOW)).toMatchObject(standing)
  })
})
