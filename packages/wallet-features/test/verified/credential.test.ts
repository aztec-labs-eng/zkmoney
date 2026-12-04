// @vitest-environment node
import { describe, expect, it } from "vitest"
import { formatDateLabel } from "../../src/dateLabels"
import {
  REAUTHORIZE_SECONDS,
  selectCredential,
  selectCredentialAction,
  selectCredentialDetail,
  selectDepositOffered,
} from "../../src/verified/credential"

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

describe("selectCredentialDetail", () => {
  it.each(["valid", "renew"] as const)("names the day a %s credential ends", (kind) => {
    const validUntil = NOW + 3 * 86_400
    expect(selectCredentialDetail({ kind, validUntil }, NOW * 1000)).toContain(
      formatDateLabel(validUntil * 1000, NOW * 1000),
    )
  })
})

describe("selectCredentialAction", () => {
  it.each([
    ["none held", null, true],
    ["one due for a new scan", NOW + REAUTHORIZE_SECONDS - 1, true],
    ["one that covers an authorization", NOW + REAUTHORIZE_SECONDS, false],
  ])("offers a scan only when one is due: %s", (_, validUntil, offered) => {
    const standing = selectCredential(validUntil === null ? null : { validUntil }, NOW)
    expect(selectCredentialAction(standing) !== undefined).toBe(offered)
  })
})

describe("selectDepositOffered", () => {
  it.each([
    ["none held", null, false],
    ["one due for a new scan", NOW + REAUTHORIZE_SECONDS - 1, false],
    ["one that covers an authorization", NOW + REAUTHORIZE_SECONDS, true],
  ])("offers a deposit only while the credential is valid: %s", (_, validUntil, offered) => {
    const standing = selectCredential(validUntil === null ? null : { validUntil }, NOW)
    expect(selectDepositOffered(standing)).toBe(offered)
  })
})
