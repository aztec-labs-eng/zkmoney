// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Capability } from "@aztec-labs/aztec.js/wallet"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { DescribedCall } from "@obsidion/sdk"
import {
  ANY_FUNCTION,
  ReadGrants,
  scopesOf,
  scopesOfCapabilities,
} from "../../../src/flows/dapp/readGrants"

const A = "0x" + "0a".repeat(32)
const B = "0x" + "0b".repeat(32)

const call = (contract: string, functionName?: string): DescribedCall => ({
  contract,
  selector: "0x12345678",
  functionName,
  args: [],
  fields: [],
})

describe("scopesOf", () => {
  it("grants each named function once, by lowercased contract", () => {
    expect(
      scopesOf({
        kind: "utility",
        calls: [call(A.toUpperCase().replace("0X", "0x"), "balance"), call(A, "balance")],
      }),
    ).toEqual([{ kind: "utility", contract: A, fn: "balance" }])
  })

  it("grants nothing when the wallet cannot name a call", () => {
    expect(scopesOf({ kind: "simulate", calls: [call(A, "get"), call(B)] })).toEqual([])
  })

  it("grants a contract's private events", () => {
    expect(scopesOf({ kind: "events", contract: B, event: "0x1", range: "{}" })).toEqual([
      { kind: "events", contract: B },
    ])
  })
})

describe("ReadGrants.covers", () => {
  const grants = new ReadGrants()
  grants.add(
    [
      { kind: "utility", contract: A, fn: "balance" },
      { kind: "simulate", contract: B, fn: ANY_FUNCTION },
      { kind: "events", contract: A },
    ],
    grants.mark(),
  )

  it("covers a granted function and no other kind or function", () => {
    expect(grants.covers({ kind: "utility", calls: [call(A, "balance")] })).toBe(true)
    expect(grants.covers({ kind: "simulate", calls: [call(A, "balance")] })).toBe(false)
    expect(grants.covers({ kind: "utility", calls: [call(A, "owner")] })).toBe(false)
  })

  it("covers a request only when every call is granted", () => {
    expect(grants.covers({ kind: "utility", calls: [call(A, "balance"), call(B, "x")] })).toBe(
      false,
    )
    expect(grants.covers({ kind: "utility", calls: [] })).toBe(false)
  })

  it("lets a wildcard cover named functions only", () => {
    expect(grants.covers({ kind: "simulate", calls: [call(B, "anything")] })).toBe(true)
    expect(grants.covers({ kind: "simulate", calls: [call(B)] })).toBe(false)
  })

  it("covers events of the granted contract only", () => {
    expect(grants.covers({ kind: "events", contract: A, event: "0x1", range: "{}" })).toBe(true)
    expect(grants.covers({ kind: "events", contract: B, event: "0x1", range: "{}" })).toBe(false)
  })
})

describe("ReadGrants state", () => {
  it("adds only missing scopes and clears on revoke", () => {
    const grants = new ReadGrants()
    const scope = { kind: "events", contract: A } as const
    grants.add([scope], grants.mark())
    const first = grants.view.get()
    grants.add([scope], grants.mark())
    expect(grants.view.get()).toBe(first)
    expect(grants.missing([scope, { kind: "events", contract: B }])).toEqual([
      { kind: "events", contract: B },
    ])
    grants.clear()
    expect(grants.view.get()).toEqual([])
  })

  it("voids a grant whose approval began before a revoke", () => {
    const grants = new ReadGrants()
    const since = grants.mark()
    grants.clear()
    expect(grants.add([{ kind: "events", contract: A }], since)).toBe(false)
    expect(grants.list()).toEqual([])
  })

  it("keeps each session's grants to itself", () => {
    const first = new ReadGrants()
    const second = new ReadGrants()
    second.add([{ kind: "events", contract: A }], second.mark())
    const read = { kind: "events", contract: A, event: "0x1", range: "{}" } as const
    expect(second.covers(read)).toBe(true)
    expect(first.covers(read)).toBe(false)
  })
})

describe("scopesOfCapabilities", () => {
  it("keeps explicit contracts and drops every-contract scopes", () => {
    const a = AztecAddress.fromStringUnsafe(A)
    const capabilities: Capability[] = [
      { type: "accounts", canGet: true },
      {
        type: "simulation",
        transactions: { scope: [{ contract: a, function: "quote" }] },
        utilities: {
          scope: [
            { contract: "*", function: "balance" },
            { contract: a, function: "*" },
          ],
        },
      },
      { type: "simulation", utilities: { scope: "*" } },
      { type: "data", privateEvents: { contracts: [a, a] } },
      { type: "data", privateEvents: { contracts: "*" } },
    ]
    expect(scopesOfCapabilities(capabilities)).toEqual([
      { kind: "simulate", contract: A, fn: "quote" },
      { kind: "utility", contract: A, fn: ANY_FUNCTION },
      { kind: "events", contract: A },
    ])
  })
})
