/**
 * Removing the paylink claim secret an earlier build wrote onto claim rows. It has to reach every
 * account stored in this browser, not just the one that happens to be signed in, and it has to
 * leave a store it cannot read alone.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

import { dropLegacyClaimSecrets } from "../src/platform/storage/dropLegacyClaimSecrets"

const SECRET = `0x${"44".repeat(32)}`
const KEY_A = "obsidion.acct_a.obsidion_transactions"
const KEY_B = "obsidion.acct_b.obsidion_transactions"

const claimRow = (over: Record<string, unknown> = {}) => ({
  txHash: "",
  status: "failed",
  kind: "paylink-claim",
  claimLinkSecret: SECRET,
  ...over,
})

const read = (key: string) => JSON.parse(localStorage.getItem(key)!) as Record<string, unknown>[]

describe("dropLegacyClaimSecrets", () => {
  beforeEach(() => localStorage.clear())

  it("clears the secret from every account, not only the active one", () => {
    localStorage.setItem(KEY_A, JSON.stringify([claimRow()]))
    localStorage.setItem(KEY_B, JSON.stringify([claimRow({ status: "pending" })]))

    dropLegacyClaimSecrets()

    // Raw storage, with no guard involved: a row nobody revisits still has to be cleaned.
    expect(localStorage.getItem(KEY_A)).not.toContain(SECRET)
    expect(localStorage.getItem(KEY_B)).not.toContain(SECRET)
    expect(read(KEY_A)[0]).not.toHaveProperty("claimLinkSecret")
    expect(read(KEY_B)[0]).not.toHaveProperty("claimLinkSecret")
  })

  it("clears failed and cancelled claims, which outlive the attempt that wrote them", () => {
    localStorage.setItem(
      KEY_A,
      JSON.stringify([
        claimRow({ status: "failed" }),
        claimRow({ status: "failed", detailedStatus: "CANCELLED" }),
      ]),
    )

    dropLegacyClaimSecrets()

    expect(localStorage.getItem(KEY_A)).not.toContain(SECRET)
    expect(read(KEY_A)).toHaveLength(2)
  })

  it("keeps everything else on the row, the creator's own recovery material included", () => {
    const create = {
      txHash: "0xabc",
      status: "success",
      kind: "paylink-create",
      payToEmailSecret: SECRET,
      fallbackSecret: `0x${"55".repeat(32)}`,
      paylink: "https://wallet/link#frag",
    }
    localStorage.setItem(KEY_A, JSON.stringify([create, claimRow({ memo: "thanks" })]))

    dropLegacyClaimSecrets()

    // The creator's row is a separate, larger exposure and is knowingly out of scope here.
    expect(read(KEY_A)[0]).toEqual(create)
    expect(read(KEY_A)[1]).toMatchObject({ memo: "thanks", kind: "paylink-claim" })
  })

  it("leaves the new identity alone across repeated runs", () => {
    const withId = [{ txHash: "", status: "pending", claimedPaylinkId: "0xdeadbeef" }]
    localStorage.setItem(KEY_A, JSON.stringify(withId))

    dropLegacyClaimSecrets()
    dropLegacyClaimSecrets()

    expect(read(KEY_A)).toEqual(withId)
  })

  it("leaves a store it cannot read exactly as it found it", () => {
    localStorage.setItem(KEY_A, "not json at all")
    localStorage.setItem(KEY_B, JSON.stringify({ shape: "unexpected" }))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    expect(() => dropLegacyClaimSecrets()).not.toThrow()

    expect(localStorage.getItem(KEY_A)).toBe("not json at all")
    expect(localStorage.getItem(KEY_B)).toBe(JSON.stringify({ shape: "unexpected" }))
    warn.mockRestore()
  })

  it("ignores keys that are not a transaction list", () => {
    localStorage.setItem("obsidion.acct_a.obsidion_contacts", JSON.stringify([claimRow()]))

    dropLegacyClaimSecrets()

    expect(localStorage.getItem("obsidion.acct_a.obsidion_contacts")).toContain(SECRET)
  })
})
