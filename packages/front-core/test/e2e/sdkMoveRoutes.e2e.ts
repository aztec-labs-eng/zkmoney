/**
 * `sdkMoveRoutes` keeps the contract the unit tests' fake keeps, on every holding the sandbox
 * profile lists as ready. Needs `pnpm sandbox:up`.
 */
import { describe } from "vitest"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import { HOLDING_ADAPTERS, readExecutorSubsidy } from "@obsidion/sdk"
import { PlainWithdrawalSubsidyAbi } from "@oxide/l1-contracts"
import { createPublicClient, http } from "viem"
import type { Address } from "viem"
import { foundry } from "viem/chains"
import { listHoldings } from "../../src/core/services/holdings/listHoldings"
import { sdkMoveRoutes } from "../../src/core/services/moves/sdkMoveRoutes"
import { holdingCatalog } from "../../src/engine/holdings"
import type { HoldingListing } from "../../src/engine/holdings"
import { moveRoutesContract } from "../services/moves/moveRoutesContract"

const CONFIG_SERVICE = process.env.CONFIG_SERVICE_URL ?? "http://localhost:8083"
const json = async (path: string) => {
  const response = await fetch(`${CONFIG_SERVICE}${path}`)
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`)
  return response.json()
}

const [manifest, profile] = await Promise.all([
  json("/oxide/sandbox.json"),
  json("/profiles/sandbox.json"),
])
const version = profile.versions[profile.current]
const pinned = { portal: version.oxide.portal as string }
const { deployment } = pinnedOxideDeployment(manifest, pinned)
const listings = (version.holdings ?? []) as HoldingListing[]
const ready = listHoldings(holdingCatalog(deployment, pinned, listings), HOLDING_ADAPTERS).flatMap(
  (l) => (l.holding ? [l.holding] : []),
)

const l1 = createPublicClient({
  chain: foundry,
  transport: http(process.env.L1_RPC_URL ?? "http://localhost:8545"),
})
const main = deployment.bridges.find((b) => b.portal.toLowerCase() === pinned.portal.toLowerCase())!
const feed = await l1.readContract({
  address: await readExecutorSubsidy(l1, main.tuple.plainWithdrawalExecutor as Address),
  abi: PlainWithdrawalSubsidyAbi,
  functionName: "PRICE_FEED",
})
const routes = sdkMoveRoutes(l1, { feed })

describe.each(ready.map((holding) => [holding.featureId, holding] as const))(
  "sdkMoveRoutes on %s keeps the MoveRoutes contract",
  (_, holding) => {
    moveRoutesContract(async () => ({
      routes,
      holding,
      adapters: HOLDING_ADAPTERS,
      amount: 100n * 10n ** 18n,
    }))
  },
)
