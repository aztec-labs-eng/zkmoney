// @vitest-environment node
/** The savings capture fixtures are deployments and vaults the wallet's own reads accept. */
import { expect, it } from "vitest"
import { createPublicClient, custom } from "viem"
import { createPace } from "@obsidion/core/cadence"
import { holdingCatalog, pinnedHoldings } from "@obsidion/core/oxide"
import { RATE_SCALE, holdingPrices, memoryStore, queries } from "@obsidion/front-core"
import { createL1RpcHandler } from "../../src/dev/fakeL1Rpc"
import {
  savingsDeployment,
  savingsListed,
  savingsRpc,
} from "../../scripts/ui-capture/fixtures/savings-seed"

/** The wallet's price read over the fixture's L1. */
const prices = () => {
  const handle = savingsRpc(createL1RpcHandler(31337))
  const l1 = createPublicClient({
    transport: custom({ request: ({ method, params }) => handle(method, params) }),
  })
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => 0 })
  return holdingPrices(
    query,
    () => l1,
    () => 0,
  )
}

it("lists one Sky holding by default and prices it with a rate", async () => {
  const deployment = pinnedHoldings(savingsDeployment())
  expect(deployment.rejected).toEqual([])
  const [holding, ...others] = holdingCatalog(deployment, undefined).holdings
  expect(others).toEqual([])
  expect(holding?.rail).toBe("skyEscrow")

  const price = await prices()(holding!).read()
  expect(price.sharePrice).toBeGreaterThan(10n ** BigInt(price.shareDecimals))
  expect(price.rate).toBeGreaterThan(RATE_SCALE / 100n)
  expect(price.rate).toBeLessThan(RATE_SCALE / 10n)
  expect(price).toMatchObject({ shareSymbol: "sUSDS", assetSymbol: "USDS" })
})

it("lists a USDC vault on the executor beside Sky, priced in its asset's six decimals", async () => {
  const deployment = pinnedHoldings(savingsDeployment("vaults"))
  expect(deployment.rejected).toEqual([])
  const { holdings } = holdingCatalog(deployment, savingsListed("vaults"))
  expect(holdings.map((h) => h.rail)).toEqual(["skyEscrow", "executor"])

  const price = await prices()(holdings[1]!).read()
  expect(price).toMatchObject({
    shareDecimals: 18,
    shareSymbol: "vUSDC",
    assetDecimals: 6,
    assetSymbol: "USDC",
  })
  expect(price.sharePrice).toBeGreaterThan(10n ** 6n)
  expect(price.rate).toBeGreaterThan(RATE_SCALE / 100n)
  expect(price.rate).toBeLessThan(RATE_SCALE / 10n)
})

it("lists the vault first under the capped fixture, so a move in goes to it", () => {
  const deployment = pinnedHoldings(savingsDeployment("capped"))
  expect(deployment.rejected).toEqual([])
  const { holdings } = holdingCatalog(deployment, savingsListed("capped"))
  expect(holdings.map((h) => h.rail)).toEqual(["executor", "skyEscrow"])
})
