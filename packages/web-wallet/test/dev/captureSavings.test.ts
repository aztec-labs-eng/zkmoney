// @vitest-environment node
/** The savings capture fixture is a deployment and a vault the wallet's own reads accept. */
import { expect, it } from "vitest"
import { createPublicClient, custom } from "viem"
import { createPace } from "@obsidion/core/cadence"
import { holdingCatalog, pinnedHoldings } from "@obsidion/core/oxide"
import { RATE_SCALE, holdingPrices, memoryStore, queries } from "@obsidion/front-core"
import { createL1RpcHandler } from "../../src/dev/fakeL1Rpc"
import { savingsDeployment, savingsRpc } from "../../scripts/ui-capture/fixtures/savings-seed"

it("lists one Sky holding by default and prices it with a rate", async () => {
  const deployment = pinnedHoldings(savingsDeployment())
  expect(deployment.rejected).toEqual([])
  const [holding, ...others] = holdingCatalog(deployment, undefined).holdings
  expect(others).toEqual([])
  expect(holding?.rail).toBe("skyEscrow")

  const handle = savingsRpc(createL1RpcHandler(31337))
  const l1 = createPublicClient({
    transport: custom({ request: ({ method, params }) => handle(method, params) }),
  })
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => 0 })
  const price = await holdingPrices(
    query,
    () => l1,
    () => 0,
  )(holding!).read()
  expect(price.sharePrice).toBeGreaterThan(10n ** BigInt(price.shareDecimals))
  expect(price.rate).toBeGreaterThan(RATE_SCALE / 100n)
  expect(price.rate).toBeLessThan(RATE_SCALE / 10n)
  expect(price.assetSymbol).toBe("USDS")
})
