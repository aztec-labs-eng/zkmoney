/**
 * `sdkVaultRoutes` keeps the contract the unit tests' fake keeps, on every vault position the
 * sandbox profile lists as ready. Needs `pnpm sandbox:up`.
 */
import { describe } from "vitest"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import { readExecutorSubsidy, VAULT_CONVERSIONS } from "@obsidion/sdk"
import { PlainWithdrawalSubsidyAbi } from "@oxide/l1-contracts"
import { createPublicClient, http, type Address } from "viem"
import { foundry } from "viem/chains"
import { listPositions } from "../../src/core/services/positions/listPositions"
import { sdkVaultRoutes } from "../../src/core/services/positions/sdkVaultRoutes"
import { positionCatalog, type PositionListing } from "../../src/engine/positions"
import { vaultRoutesContract } from "../services/positions/vaultRoutesContract"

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
const listings = (version.positions ?? []) as PositionListing[]
const ready = listPositions(
  positionCatalog(deployment, pinned, listings),
  VAULT_CONVERSIONS,
).flatMap((l) => (l.position ? [l.position] : []))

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
const routes = sdkVaultRoutes(l1, { feed })

describe.each(ready.map((position) => [position.featureId, position] as const))(
  "sdkVaultRoutes on %s keeps the VaultRoutes contract",
  (_, position) => {
    vaultRoutesContract(async () => ({
      routes,
      position,
      conversions: VAULT_CONVERSIONS,
      amount: 100n * 10n ** 18n,
    }))
  },
)
