// @vitest-environment node
import { describe, expect, it } from "vitest"
import { ContractFunctionRevertedError, type PublicClient } from "viem"
import { readSweepTerms } from "../../../src/flows/sipa/selfSweep"

const forwardingTable = `0x${"aa".repeat(20)}` as const
const token = `0x${"22".repeat(20)}` as const
const route = { forwardingTable, token, rowKey: `0x${"d1".repeat(20)}` as const }

/** A client whose forwarding table answers `rowFor` with `row`: a revert where it has none. */
const tableClient = (row: () => unknown) =>
  ({
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "rowFor") return row()
      throw new Error(`unexpected read ${functionName}`)
    },
  } as unknown as PublicClient)

const noRow = tableClient(() => {
  throw new ContractFunctionRevertedError({ abi: [], functionName: "rowFor" })
})

describe("readSweepTerms", () => {
  it.each([
    ["names the token a record holds", "USDT", { code: "sweep.noRoute", data: { symbol: "USDT" } }],
    ["says only that there is no route without one", undefined, { code: "sweep.noRouteUnnamed" }],
  ])("on a table with no row for the token, %s", async (_, symbol, expected) => {
    await expect(readSweepTerms(noRow, route, symbol)).rejects.toMatchObject(expected)
  })

  it("passes any other failure through", async () => {
    const down = new Error("rpc down")
    const client = tableClient(() => {
      throw down
    })
    await expect(readSweepTerms(client, route, "USDT")).rejects.toBe(down)
  })
})
