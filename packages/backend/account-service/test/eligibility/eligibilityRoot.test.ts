import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { BarretenbergSync } from "@aztec-foundation/bb.js"
import { ELIGIBILITY_ROOT } from "@obsidion/core/constants"
import { pastUserLeaves, pastUserList, pastUserRoot } from "../../src/eligibility/leaves.js"

const TREE_DEPTH = 19
const PAST_USER = 1n
const toBytes = (v: bigint) => Buffer.from(v.toString(16).padStart(64, "0"), "hex")
const toHex = (b: Uint8Array) => `0x${Buffer.from(b).toString("hex")}`

describe("past-user tree", () => {
  let api: BarretenbergSync
  const hash2 = (l: bigint, r: bigint) =>
    BigInt(toHex(api.poseidon2Hash({ inputs: [toBytes(l), toBytes(r)] }).hash))

  beforeAll(async () => {
    await BarretenbergSync.initSingleton()
    api = BarretenbergSync.getSingleton()
  })

  it("rebuilds the pinned root from the committed address list", () => {
    const list = readFileSync(
      resolve(__dirname, "../../data/eligibility/zkmoney-addresses.txt"),
      "utf-8",
    )
    const addresses = new Set(
      list
        .split("\n")
        .map((l) => l.trim().toLowerCase())
        .filter(Boolean),
    )
    let layer = [...addresses]
      .map((a) => hash2(PAST_USER, BigInt(a)))
      .sort((a, b) => (a < b ? -1 : 1))
    let zero = 0n
    for (let level = 0; level < TREE_DEPTH; level++) {
      const next: bigint[] = []
      for (let i = 0; i < layer.length; i += 2) next.push(hash2(layer[i]!, layer[i + 1] ?? zero))
      layer = next
      zero = hash2(zero, zero)
    }
    expect(toHex(toBytes(layer[0]!))).toBe(ELIGIBILITY_ROOT)
  }, 120_000)

  it("derives the pinned root from the served leaves, and a different one with extra addresses", async () => {
    const list = new URL("../../data/eligibility/zkmoney-addresses.txt", import.meta.url)
    expect(await pastUserRoot(await pastUserLeaves(await pastUserList(list)))).toBe(
      ELIGIBILITY_ROOT,
    )
    const extended = await pastUserList(list, ["0x2823C4EFef492EAD4CF896cC57281DfB9b2352CE"])
    expect(await pastUserRoot(await pastUserLeaves(extended))).not.toBe(ELIGIBILITY_ROOT)
  }, 240_000)
})
