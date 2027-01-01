/**
 * Deploys a migration feature for a frozen-to-be source portal on a destination deployment of the sandbox manifest:
 * a `MigrationExecutor` from the source portal into the destination portal, written into the destination deployment of
 * the served manifest. The wallet finds the feature by its `variables.sourcePortal`.
 *
 * Usage:
 *   pnpm --filter @obsidion/sandbox-env oxide:sandbox:migration-feature --source-portal <portal>
 *     [--destination-portal <portal>] [--redeploy]
 */
import { parseArgs } from "util"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { deployMigrationExecutor } from "@obsidion/l1-contracts/deploy/deploy_migration_executor.js"
import { findMigrationFeature, type DeploymentFeature } from "@obsidion/l1-contracts/migration.js"
import { getAddress, isAddress, parseAbi, zeroHash, type Address, type Hex } from "viem"
import { foundry } from "viem/chains"
import { atomicWrite } from "./lib/atomicWrite.js"
import { deployMockPriceFeed } from "./lib/sandboxPriceFeed.js"
import { oxideManifestEntries } from "@obsidion/core/oxide"
import {
  readSandboxManifest,
  sandboxPortal,
  sandboxTuple,
  withDeploymentFeature,
  type SandboxFeature,
} from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const DEFAULT_L1_RPC_URL = "http://localhost:8545"
// The sandbox deployer owns every portal.
const DEFAULT_DEPLOYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const MIGRATION_PROJECT = "migration"

const PORTAL_ABI = parseAbi(["function UNDERLYING() view returns (address)"])

const env = (name: string, fallback = "") => process.env[name] || fallback
const sameAddress = (a: unknown, b: string): boolean =>
  typeof a === "string" && a.toLowerCase() === b.toLowerCase()

const HELP = `Usage:
  pnpm --filter @obsidion/sandbox-env oxide:sandbox:migration-feature --source-portal <portal>
    [--destination-portal <portal>] [--redeploy]

Deploys a MigrationExecutor from the source portal into the destination portal, and writes the
feature "fea-migration-<source portal 0x+8>-<label>" into the destination deployment of the
sandbox manifest, which config-service serves. You can deploy it before or after you freeze the
source portal. The source and destination portals must have the same underlying.

  --source-portal <portal>       The portal that the wallet migrates from (required)
  --destination-portal <portal>  The portal that receives the funds (default: OXIDE_PORTAL, else
                                 the fee token's bridge of the manifest's newest deployment)
  --redeploy                     Deploy a new executor also when the manifest lists one for the
                                 source portal (default: use the listed one)
  --manifestPath <path>          Sandbox manifest (default: ${SANDBOX_MANIFEST_PATH})

Env: L1_RPC_URL (default ${DEFAULT_L1_RPC_URL}), L1_PRIVATE_KEY (default: Anvil account #0, the
sandbox deployer).`

function requireAddress(value: string | undefined, flag: string): Address {
  if (!value || !isAddress(value)) throw new Error(`${flag} must be an L1 address, got ${value}`)
  return getAddress(value)
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "source-portal": { type: "string" },
      "destination-portal": { type: "string" },
      "redeploy": { type: "boolean", default: false },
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
    values["destination-portal"] ?? sandboxPortal(process.env, manifestPath),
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
  const feeToken = requireAddress(String(entry.feeToken), `deployment ${label} feeToken`)

  const client = createExtendedL1Client(
    [env("L1_RPC_URL", DEFAULT_L1_RPC_URL)],
    env("L1_PRIVATE_KEY", DEFAULT_DEPLOYER_KEY) as Hex,
    foundry,
  )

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

  const features = (entry.features ?? {}) as Record<string, DeploymentFeature>
  const listed = findMigrationFeature(features, source)
  const listedHasCode =
    listed !== undefined && (await client.getCode({ address: listed.executor })) !== undefined
  let executor: Address
  if (listed && listedHasCode && !values.redeploy) {
    executor = listed.executor
    console.log(
      `Using the listed executor ${executor} of feature ${listed.id} (--redeploy deploys a new one).`,
    )
  } else {
    if (listed && !listedHasCode) {
      console.log(`The listed executor ${listed.executor} has no code; deploying a new one.`)
    }
    // The executor's constructor also creates a subsidy, which pays only through an
    // OperationExecutor. The sandbox names none.
    const deployed = await deployMigrationExecutor(client, {
      sourcePortal: EthAddress.fromString(source),
      destinationPortal: EthAddress.fromString(destination),
      payoutToken: EthAddress.fromString(feeToken),
      subsidyOwner: EthAddress.fromString(client.account.address),
      operationExecutorCodeHash: zeroHash,
      priceFeed: await deployMockPriceFeed(client),
    })
    executor = getAddress(deployed.executor.toString())
    console.log(`Deployed executor ${executor}.`)
  }

  const id = `fea-migration-${source.slice(2, 10).toLowerCase()}-${label}`
  const feature: SandboxFeature = {
    project: MIGRATION_PROJECT,
    bridges: { destination: bridgeId },
    contracts: { migrationExecutor: executor },
    variables: { sourcePortal: source },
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
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
