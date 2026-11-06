import { describe } from "vitest"
import { holdingCatalog } from "../../../src/engine/holdings"
import { readyHolding } from "../../../src/core/services/holdings/listHoldings"
import { DAI_PORTAL, harness, SKY_DEPLOYMENT, SKY_ESCROW_LISTING } from "./fixtures"
import { moveRoutesContract } from "./moveRoutesContract"

describe("fakeRoutes keeps the MoveRoutes contract", () => {
  moveRoutesContract(async () => {
    const { deps, routes } = harness()
    return {
      routes,
      holding: readyHolding(deps.listed, "fea-vault-mock"),
      adapters: deps.adapters,
      amount: 100n,
    }
  })
})

describe("fakeEscrowRoutes keeps the MoveRoutes contract", () => {
  moveRoutesContract(async () => {
    const catalog = holdingCatalog(SKY_DEPLOYMENT, { portal: DAI_PORTAL }, [SKY_ESCROW_LISTING])
    const { deps, escrowRoutes } = harness(undefined, undefined, catalog)
    return {
      routes: escrowRoutes,
      holding: readyHolding(deps.listed, "fea-sky-sandbox"),
      adapters: deps.adapters,
      amount: 30n,
    }
  })
})
