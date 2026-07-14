import { describe, it, expect } from "vitest"
import { composeWireNameHash } from "../../src/core/services/wireDomain"

// `cast namehash "alice.oxidestaging.eth"` — the byte-exact wire node.
const ALICE_OXIDESTAGING = "0x362ff52ec1322af82c3743567f194601ce6513a0f846f8851a1334e3bdd706cd"

describe("composeWireNameHash", () => {
  it("namehashes <bareTag>.<ensDomain> byte-for-byte", () => {
    expect(composeWireNameHash("alice", "oxidestaging.eth")).toBe(ALICE_OXIDESTAGING)
  })

  it("does not double-append when the tag already carries the wire suffix", () => {
    expect(composeWireNameHash("alice.oxidestaging.eth", "oxidestaging.eth")).toBe(ALICE_OXIDESTAGING)
  })

  it("uses the supplied wire domain, so different domains yield different nodes", () => {
    expect(composeWireNameHash("alice", "oxidestaging.eth")).not.toBe(
      composeWireNameHash("alice", "zk.money"),
    )
  })

  it("rejects an empty tag or empty ensDomain", () => {
    expect(() => composeWireNameHash("", "oxidestaging.eth")).toThrow()
    expect(() => composeWireNameHash("   ", "oxidestaging.eth")).toThrow()
    expect(() => composeWireNameHash("alice", "")).toThrow()
  })
})
