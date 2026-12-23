// RELAY_GAS_LIMITS holds the values of RelayGasLimits.sol, which the relay gas tests hold to the
// contracts, and every limit has the cap of its relay target.
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { RELAY_GAS_LIMITS } from "./relay_gas_limits.js"

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8")
const literal = (text: string) => BigInt(text.trim().replace(/_/g, ""))

const solidity = new Map(
  [
    ...read("../solidity/test/relay/RelayGasLimits.sol").matchAll(
      /uint\d+\s+internal\s+constant\s+(\w+)\s*=\s*([0-9_]+)\s*;/g,
    ),
  ].map(([, name, value]) => [name!, literal(value!)]),
)

const typescript = new Map<string, bigint>(Object.entries(RELAY_GAS_LIMITS))
const names = [...solidity.keys()]
const caps = names.filter((name) => name.endsWith("_CAP"))
const limits = names.filter((name) => !name.endsWith("_CAP"))

/** The caps of a limit: those named after the limit, or after the words it starts with. */
const capsOf = (limit: string) =>
  caps.filter((cap) => {
    const target = cap.slice(0, -"_CAP".length)
    return limit === target || limit.startsWith(`${target}_`)
  })

describe("the relay gas limits", () => {
  it("has the same constants in Solidity and TypeScript", () => {
    expect(names.length).toBeGreaterThan(0)
    expect([...typescript.keys()].sort()).toEqual([...names].sort())
  })

  it.each(names)("%s has one value in Solidity and TypeScript", (name) => {
    expect(typescript.get(name)).toBe(solidity.get(name))
  })

  it.each(limits)("%s has one cap, which is 1.4 times it or more", (limit) => {
    const own = capsOf(limit)
    expect(own).toHaveLength(1)
    expect(solidity.get(own[0]!)! * 10n).toBeGreaterThanOrEqual(solidity.get(limit)! * 14n)
  })
})
