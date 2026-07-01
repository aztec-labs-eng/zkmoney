import { describe, it, expect } from "vitest"
import { composeWireNameHash } from "../../../src/platform/oxide/wireDomain"

// `cast namehash "alice.oxidedev.eth"` — the byte-exact wire node.
const ALICE_OXIDEDEV = "0xb7d6f0b63c4bf46885e85b261ff4f8d4c2461b29c6159fd239426d839b9e1d3c"

describe("composeWireNameHash", () => {
  it("namehashes <bareTag>.<ensDomain> byte-for-byte", () => {
    expect(composeWireNameHash("alice", "oxidedev.eth")).toBe(ALICE_OXIDEDEV)
  })

  it("does not double-append when the tag already carries the wire suffix", () => {
    expect(composeWireNameHash("alice.oxidedev.eth", "oxidedev.eth")).toBe(ALICE_OXIDEDEV)
  })

  it("binds to the wire ensDomain, never the zk.money display brand", () => {
    expect(composeWireNameHash("alice", "oxidedev.eth")).not.toBe(
      composeWireNameHash("alice", "zk.money"),
    )
  })

  it("rejects an empty tag or empty ensDomain", () => {
    expect(() => composeWireNameHash("", "oxidedev.eth")).toThrow()
    expect(() => composeWireNameHash("   ", "oxidedev.eth")).toThrow()
    expect(() => composeWireNameHash("alice", "")).toThrow()
  })
})
