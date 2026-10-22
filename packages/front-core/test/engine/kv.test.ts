import { describe, expect, it } from "vitest"
import { createMemoryKv, prefixedKv } from "../../src/engine/kv"
import { kvContract } from "./kvContract"

kvContract("memory", () => createMemoryKv())
kvContract("prefixed", () => prefixedKv(createMemoryKv(), "ns."))

describe("prefixedKv", () => {
  it("reads and writes only under its prefix", async () => {
    const entries = new Map([["other", "x"]])
    const kv = prefixedKv(createMemoryKv(entries), "ns.")
    kv.setItem("a", "1")
    await kv.commitTransaction([["b", "2"]])
    expect([...entries.keys()].sort()).toEqual(["ns.a", "ns.b", "other"])
    expect(kv.keys().sort()).toEqual(["a", "b"])
    expect(kv.getItem("other")).toBeNull()
  })
})
