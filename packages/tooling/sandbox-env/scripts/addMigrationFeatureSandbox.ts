/**
 * Deploys a migration feature for a frozen-to-be source portal on a destination deployment of the sandbox manifest:
 * a `MigrationExecutor` from the source portal into the destination portal, and the `MigrationSubsidy` that its
 * constructor creates. The script sets the subsidy config, funds the subsidy with the destination deployment's fee
 * token, and writes the feature into the destination deployment of the served manifest. The wallet finds the feature
 * by its `variables.sourcePortal`.
 *
 * Usage:
 *   pnpm --filter @obsidion/sandbox-env oxide:sandbox:migration-feature --source-portal <portal>
 *     [--destination-portal <portal>] [--fund <amount>] [--profit <amount>] [--max <amount>] [--min <amount>]
 *     [--redeploy]
 */
import { parseArgs } from "util"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { deployMigrationExecutor } from "@obsidion/l1-contracts/deploy/deploy_migration_executor.js"
import { findMigrationFeature, type DeploymentFeature } from "@obsidion/l1-contracts/migration.js"
import {
  MigrationSubsidyAbi,
  MintableTokenAbi,
  StablecoinWithdrawalExecutorAbi,
} from "@obsidion/l1-contracts/artifacts.js"
import {
  formatUnits,
  getAddress,
  isAddress,
  keccak256,
  parseAbi,
  parseUnits,
  type Address,
  type Hex,
} from "viem"
import { foundry } from "viem/chains"
import { atomicWrite } from "./lib/atomicWrite.js"
import { oxideManifestEntries } from "@obsidion/core/oxide"
import {
  newestPortal,
  readSandboxManifest,
  sandboxPortal,
  sandboxTuple,
  withDeploymentFeature,
  type SandboxFeature,
} from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const DEFAULT_L1_RPC_URL = "http://localhost:8545"
// The sandbox deployer owns every portal and subsidy; it is also the relayer's key.
const DEFAULT_DEPLOYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
/** The relayer sends from the same key, so a send can lose the nonce race. */
const NONCE_RACE = /nonce too low|replacement transaction underpriced|already known/i
const MIGRATION_PROJECT = "migration"

const PORTAL_ABI = parseAbi(["function UNDERLYING() view returns (address)"])
const ERC20_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
])

const env = (name: string, fallback = "") => process.env[name] || fallback
const sameAddress = (a: unknown, b: string): boolean =>
  typeof a === "string" && a.toLowerCase() === b.toLowerCase()

const HELP = `Usage:
  pnpm --filter @obsidion/sandbox-env oxide:sandbox:migration-feature --source-portal <portal>
    [--destination-portal <portal>] [--fund <amount>] [--profit <amount>] [--max <amount>]
    [--min <amount>] [--redeploy]

Deploys a MigrationExecutor from the source portal into the destination portal, and its
MigrationSubsidy. Sets the subsidy config, funds the subsidy, and writes the feature
"fea-migration-<source portal 0x+8>-<label>" into the destination deployment of the sandbox
manifest, which config-service serves. You can deploy it before or after you freeze the source
portal. The subsidy pays only after the source portal is frozen.

The subsidy pays the relayer in the destination deployment's fee token (DAI), also when the
source portal is sUSDS. The source and destination portals must have the same underlying.

  --source-portal <portal>       The portal that the wallet migrates from (required)
  --destination-portal <portal>  The portal that receives the funds (default: the sandbox pin,
                                 OXIDE_PORTAL in oxide-relayer/.env.sandbox, else the manifest's
                                 newest portal)
  --fund <amount>                Fee-token balance that the subsidy holds after the run; the
                                 script mints the difference (default: 1000)
  --profit <amount>              setConfig targetRelayerProfit, in fee-token units (default: 0.1)
  --max <amount>                 setConfig maxSubsidyPerOperation, in fee-token units (default: 50)
  --min <amount>                 setConfig minMigratedAmount, in fee-token units (default: 1)
  --redeploy                     Deploy a new executor also when the manifest lists one for the
                                 source portal (default: use the listed one)
  --price-feed <address>         ETH/USD feed of the subsidy (default: the PRICE_FEED of the
                                 destination deployment's stablecoin withdrawal executor)
  --manifestPath <path>          Sandbox manifest (default: ${SANDBOX_MANIFEST_PATH})

Env: L1_RPC_URL (default ${DEFAULT_L1_RPC_URL}), L1_PRIVATE_KEY (default: Anvil account #0, the
sandbox deployer, which becomes the subsidy owner).`

function requireAddress(value: string | undefined, flag: string): Address {
  if (!value || !isAddress(value)) throw new Error(`${flag} must be an L1 address, got ${value}`)
  return getAddress(value)
}

function defaultDestination(manifest: unknown): string {
  try {
    return sandboxPortal()
  } catch {
    return newestPortal(manifest)
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "source-portal": { type: "string" },
      "destination-portal": { type: "string" },
      "fund": { type: "string", default: "1000" },
      "profit": { type: "string", default: "0.1" },
      "max": { type: "string", default: "50" },
      "min": { type: "string", default: "1" },
      "redeploy": { type: "boolean", default: false },
      "price-feed": { type: "string" },
      "manifestPath": { type: "string", default: SANDBOX_MANIFEST_PATH },
      "help": { type: "boolean", short: "h", default: false },
    },
  })
  if (values.help) {
    console.log(HELP)
    return
  }

  const manifestPath = String(values.manifestPath)
  const live = readSandboxManifest(manifestPath)
  const source = requireAddress(values["source-portal"], "--source-portal")
  const destination = requireAddress(
    values["destination-portal"] ?? defaultDestination(live),
    "--destination-portal",
  )
  if (sameAddress(source, destination)) {
    throw new Error(`the source and destination portals are the same: ${source}`)
  }
  const entries = oxideManifestEntries(live)
  const entry = entries.find((d) => sameAddress(String(d.portal), destination))
  if (!entry) throw new Error(`${manifestPath} lists no bridge with portal ${destination}`)
  if (!entries.some((d) => sameAddress(String(d.portal), source))) {
    console.warn(`The manifest lists no bridge with portal ${source}; the script continues.`)
  }
  const label = String(entry.label)
  const bridgeId = String(entry.bridgeId)
  const payoutToken = requireAddress(String(entry.feeToken), `deployment ${label} feeToken`)
  const operationExecutor = requireAddress(
    String(entry.operationExecutor),
    `deployment ${label} operationExecutor`,
  )

  const client = createExtendedL1Client(
    [env("L1_RPC_URL", DEFAULT_L1_RPC_URL)],
    env("L1_PRIVATE_KEY", DEFAULT_DEPLOYER_KEY) as Hex,
    foundry,
  )
  const send = async (write: () => Promise<Hex>, what: string): Promise<void> => {
    for (let attempt = 1; ; attempt++) {
      try {
        const receipt = await client.waitForTransactionReceipt({ hash: await write() })
        if (receipt.status !== "success")
          throw new Error(`${what} reverted: ${receipt.transactionHash}`)
        return
      } catch (error) {
        if (attempt >= 3 || !NONCE_RACE.test(String(error))) throw error
        await new Promise((done) => setTimeout(done, 1_000))
      }
    }
  }

  const [sourceUnderlying, destinationUnderlying] = await Promise.all(
    [source, destination].map((address) =>
      client.readContract({ address, abi: PORTAL_ABI, functionName: "UNDERLYING" }),
    ),
  )
  if (!sameAddress(sourceUnderlying, destinationUnderlying!)) {
    throw new Error(
      `portal ${source} holds ${sourceUnderlying} and portal ${destination} holds ` +
        `${destinationUnderlying}: the executor migrates only between portals of one underlying`,
    )
  }

  const [decimals, symbol] = await Promise.all([
    client.readContract({ address: payoutToken, abi: ERC20_ABI, functionName: "decimals" }),
    client.readContract({ address: payoutToken, abi: ERC20_ABI, functionName: "symbol" }),
  ])
  const units = (flag: "fund" | "profit" | "max" | "min") =>
    parseUnits(String(values[flag]), decimals)

  const code = await client.getCode({ address: operationExecutor })
  if (!code) throw new Error(`OperationExecutor ${operationExecutor} has no code`)
  const operationExecutorCodeHash = keccak256(code)

  const features = (entry.features ?? {}) as Record<string, DeploymentFeature>
  const listed = findMigrationFeature(features, source)
  const listedHasCode =
    listed !== undefined && (await client.getCode({ address: listed.executor })) !== undefined
  let executor: Address
  let subsidy: Address
  if (listed && listedHasCode && !values.redeploy) {
    executor = listed.executor
    subsidy = listed.subsidy
    console.log(
      `Using the listed executor ${executor} of feature ${listed.id} (--redeploy deploys a new one).`,
    )
  } else {
    if (listed && !listedHasCode) {
      console.log(`The listed executor ${listed.executor} has no code; deploying a new one.`)
    }
    const priceFeed = values["price-feed"]
      ? requireAddress(values["price-feed"], "--price-feed")
      : await client.readContract({
          address: requireAddress(
            entries.flatMap((d) =>
              d.label === entry.label && d.stablecoinWithdrawalExecutor
                ? [String(d.stablecoinWithdrawalExecutor)]
                : [],
            )[0],
            `deployment ${label} stablecoinWithdrawalExecutor`,
          ),
          abi: StablecoinWithdrawalExecutorAbi,
          functionName: "PRICE_FEED",
        })
    const deployed = await deployMigrationExecutor(client, {
      sourcePortal: EthAddress.fromString(source),
      destinationPortal: EthAddress.fromString(destination),
      payoutToken: EthAddress.fromString(payoutToken),
      subsidyOwner: EthAddress.fromString(client.account.address),
      operationExecutorCodeHash,
      priceFeed: EthAddress.fromString(priceFeed),
    })
    executor = getAddress(deployed.executor.toString())
    subsidy = getAddress(deployed.subsidy.toString())
    console.log(`Deployed executor ${executor} with subsidy ${subsidy} (price feed ${priceFeed}).`)
  }

  await send(
    () =>
      client.writeContract({
        address: subsidy,
        abi: MigrationSubsidyAbi,
        functionName: "setConfig",
        args: [units("profit"), units("max"), units("min")],
      }),
    "setConfig",
  )
  const balanceOf = () =>
    client.readContract({
      address: payoutToken,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [subsidy],
    })
  const shortfall = units("fund") - (await balanceOf())
  if (shortfall > 0n) {
    await send(
      () =>
        client.writeContract({
          address: payoutToken,
          abi: MintableTokenAbi,
          functionName: "mint",
          args: [subsidy, shortfall],
        }),
      "mint",
    )
  }

  const id = `fea-migration-${source.slice(2, 10).toLowerCase()}-${label}`
  const feature: SandboxFeature = {
    project: MIGRATION_PROJECT,
    bridges: { destination: bridgeId },
    contracts: { migrationExecutor: executor, migrationExecutorSubsidy: subsidy },
    variables: { sourcePortal: source, payoutToken, operationExecutorCodeHash },
  }
  const next = withDeploymentFeature(
    live,
    label,
    id,
    feature,
    (_, other) =>
      other.project === MIGRATION_PROJECT && sameAddress(other.variables?.sourcePortal, source),
  )
  // The wallet reads the entry back; fail before the write when it cannot.
  sandboxTuple(next, destination)
  atomicWrite(manifestPath, `${JSON.stringify(next, null, 2)}\n`)

  console.log(`Wrote feature ${id} on deployment ${label}: ${manifestPath}`)
  console.log(`  source portal       ${source}`)
  console.log(`  destination portal  ${destination} (${bridgeId})`)
  console.log(`  executor            ${executor}`)
  console.log(`  subsidy             ${subsidy}`)
  console.log(`  subsidy balance     ${formatUnits(await balanceOf(), decimals)} ${symbol}`)
  console.log(
    `  config              profit ${values.profit}, max ${values.max}, min ${values.min} ${symbol}`,
  )
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
