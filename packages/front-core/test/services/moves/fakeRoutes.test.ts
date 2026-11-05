import { describe } from "vitest"
import { readyHolding } from "../../../src/core/services/holdings/listHoldings"
import { harness } from "./fixtures"
import { moveRoutesContract } from "./moveRoutesContract"

describe("fakeRoutes keeps the MoveRoutes contract", () => {
  moveRoutesContract(async () => {
    const { deps } = harness()
    return {
      routes: deps.routes,
      holding: readyHolding(deps.listed, "fea-vault-mock"),
      adapters: deps.adapters,
      amount: 100n,
    }
  })
})
