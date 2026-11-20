// @vitest-environment node
/** The registration sweep fee, as the deployment's forwarding table prices it on L1. */
import { describe, expect, it } from "vitest"
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  getAddress,
  parseAbi,
  type Hex,
  type PublicClient,
} from "viem"
import { createPace } from "@obsidion/core/cadence"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { OxideSipaIntent } from "@obsidion/sdk"
import { chainPricing } from "../../src/core/registration/registrationPricing"
import { queries } from "../../src/engine/runtime/query"
import { memoryStore } from "../../src/engine/store/store"

const TABLE = `0x${"aa".repeat(20)}` as const
const FEE_TOKEN = `0x${"fe".repeat(20)}` as const
const PORTAL = `0x${"11".repeat(20)}` as const
const abi = parseAbi([
  "function rowFor(address token, uint8 intent) view returns (address, address, uint128, uint128)",
  "function TX_AMOUNT_CAP() view returns (uint256)",
])

/** An L1 node that answers the table's row and the portal's cap, and records each row read. */
function l1Node() {
  const rows: unknown[] = []
  const answer = (data: Hex) => {
    const read = decodeFunctionData({ abi, data })
    if (read.functionName === "rowFor") rows.push(read.args)
    return read.functionName === "rowFor"
      ? encodeFunctionResult({ abi, functionName: "rowFor", result: [PORTAL, PORTAL, 3n, 4n] })
      : encodeFunctionResult({ abi, functionName: "TX_AMOUNT_CAP", result: 10n ** 24n })
  }
  const client = createPublicClient({
    transport: custom({ request: async ({ params }) => answer(params[0].data) }),
  }) as PublicClient
  return { rows, client }
}

/** A page whose pinned bridge is `tuple`. */
function pageOf(tuple: OxideEnvTuple) {
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: Date.now })
  return {
    chain: { oxideTuple: query<[], OxideEnvTuple>("oxideTuple", { load: async () => tuple })() },
  }
}

describe("chainPricing", () => {
  it("reads the sweep fee off the fee token's registration row: its fee plus its tip", async () => {
    const page = pageOf({
      rollupVersion: "1",
      forwardingTable: TABLE,
      token: `0x${"22".repeat(20)}`,
      feeToken: FEE_TOKEN,
    } as OxideEnvTuple)
    const { rows, client } = l1Node()
    await expect(
      chainPricing(
        () => page,
        () => client,
      ).sweepFee(),
    ).resolves.toBe(7n)
    expect(rows).toEqual([[getAddress(FEE_TOKEN), OxideSipaIntent.Registration]])
  })
})
