/**
 * The production detection resolver, which must delegate to the shared matcher rather than a local
 * comparison. A tag hashes folded, so it answers in the folded form whatever casing the caller
 * arrived with. The entry-path pair (`tagMatches`/`confirmTag`) is tested in front-core.
 */
// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { composeWireNameHash, resolveLocalTag } from "@obsidion/front-core"
import { answered } from "../../../support/query"

const DOMAIN = "oxidestaging.eth"

const reads = { oxideTuple: answered({ ensDomain: DOMAIN }) } as never

describe("resolveLocalTag (production detection resolver)", () => {
  const identity = (handle: string) => ({ handle, address: "0x" + "11".repeat(32), claimedAt: 1 })

  it("delegates to the shared matcher: a stored handle resolves folded, whatever its case", async () => {
    const nameHash = composeWireNameHash("Alice", DOMAIN)
    await expect(resolveLocalTag(nameHash, reads, identity("Alice"))).resolves.toBe("alice")
  })

  it("returns null when the stored handle cannot reach the registered node", async () => {
    const otherHash = composeWireNameHash("bob", DOMAIN)
    await expect(resolveLocalTag(otherHash, reads, identity("alice"))).resolves.toBeNull()
  })
})
