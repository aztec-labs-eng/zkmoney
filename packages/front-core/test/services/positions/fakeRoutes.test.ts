import { describe } from "vitest"
import { readyPosition } from "../../../src/core/services/positions/listPositions"
import { harness } from "./fixtures"
import { vaultRoutesContract } from "./vaultRoutesContract"

describe("fakeRoutes keeps the VaultRoutes contract", () => {
  vaultRoutesContract(async () => {
    const { deps } = harness()
    return {
      routes: deps.routes,
      position: readyPosition(deps.listed, "fea-vault-mock"),
      conversions: deps.conversions,
      amount: 100n,
    }
  })
})
