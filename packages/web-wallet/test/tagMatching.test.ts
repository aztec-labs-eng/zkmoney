/**
 * The tag→nameHash match surfaces: the entry-path pair (`tagMatches`/`confirmTag`) must
 * propagate the FORM that hashed — the caller-supplied handle arrives with query-string
 * casing — and the production detection resolver must delegate to the shared matcher
 * rather than a local comparison.
 */
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"
import { composeWireNameHash } from "@obsidion/front-core"

import {
  confirmTag,
  tagMatches,
  type EnteredClaim,
} from "../src/features/onboarding/oxideOnboarding"
import { resolveLocalTag } from "../src/features/onboarding/webRegistration"
import { saveWalletIdentity } from "../src/features/identity/walletIdentity"

const DOMAIN = "oxidestaging.eth"

vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: async () => ({ ensDomain: DOMAIN }),
  requireTupleField: (tuple: Record<string, string>, field: string) => tuple[field],
}))

function claim(handle: string): EnteredClaim {
  return {
    nameHash: composeWireNameHash(handle, DOMAIN).toLowerCase() as EnteredClaim["nameHash"],
    address: "0x" + "11".repeat(32),
    ensDomain: DOMAIN,
  }
}

describe("tagMatches / confirmTag", () => {
  it("returns the lowercase form for a lowercase registration reached with query-string casing", () => {
    expect(tagMatches(claim("alice"), "Alice")).toBe("alice")
  })

  it("returns the case-preserved form for a mixed-case registration", () => {
    expect(tagMatches(claim("Alice"), "@Alice")).toBe("Alice")
  })

  it("returns null for a handle that is not the claimed tag", () => {
    expect(tagMatches(claim("alice"), "bob")).toBeNull()
  })

  it("confirmTag persists the matched form, not the caller's casing", () => {
    // finish() spreads this straight into saveWalletIdentity, so the returned handle is
    // what every later detection tick re-hashes.
    expect(confirmTag(claim("alice"), "Alice")).toEqual({
      handle: "alice",
      address: claim("alice").address,
    })
  })

  it("confirmTag throws on a non-matching handle", () => {
    expect(() => confirmTag(claim("alice"), "bob")).toThrow()
  })
})

describe("resolveLocalTag (production detection resolver)", () => {
  beforeEach(() => localStorage.clear())

  it("delegates to the shared matcher: a raw-cased stored handle matches its registration", async () => {
    saveWalletIdentity({ handle: "Alice", address: "0x" + "11".repeat(32), claimedAt: 1 })
    const nameHash = composeWireNameHash("Alice", DOMAIN)
    await expect(resolveLocalTag(nameHash, {} as never)).resolves.toBe("Alice")
  })

  it("returns null when the stored handle cannot reach the registered node", async () => {
    saveWalletIdentity({ handle: "alice", address: "0x" + "11".repeat(32), claimedAt: 1 })
    const mixedHash = composeWireNameHash("Alice", DOMAIN)
    await expect(resolveLocalTag(mixedHash, {} as never)).resolves.toBeNull()
  })
})
