import { describe, expect, it } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { rotationSweepRoutes } from "../../../src/flows/broadcasts/rotationBroadcastExecutor"

const token = (byte: string) => `0x${byte.repeat(20)}`
const FEE_TOKEN = token("d1")
const routes = [{ token: token("c1") }, { token: FEE_TOKEN.toUpperCase().replace("0X", "0x") }]
const RELAY = { ledger: "0x01", sponsor: "0x02", vault: token("7a"), executor: token("7b") }
const tuple = (over: Partial<OxideEnvTuple> = {}) =>
  ({ token: token("e0"), underlying: FEE_TOKEN, ...over } as OxideEnvTuple)

describe("the sweeps a rotation's broadcast names", () => {
  it("names every token the address accepts on a deployment that broadcasts", () => {
    expect(rotationSweepRoutes(tuple(), routes)).toEqual(routes)
  })

  it("names the fee token's sweep alone on a relay deployment", () => {
    expect(rotationSweepRoutes(tuple({ relay: RELAY } as never), routes)).toEqual([routes[1]])
  })

  it("keeps every sweep when the table routes none of the fee token", () => {
    const others = [{ token: token("c1") }, { token: token("b1") }]
    expect(rotationSweepRoutes(tuple({ relay: RELAY } as never), others)).toEqual(others)
  })
})
