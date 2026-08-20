#!/usr/bin/env tsx
/**
 * Publishes Aztec's canonical PublicChecks (class + instance) if missing.
 *
 * Paylink claims need this on-chain. Sandbox tests call ensurePublicChecksPublished;
 * testnet deploy historically did not.
 *
 * Usage:
 *   pnpm publish:public-checks -n testnet --version 0.0.3
 *
 * Requires ADMIN_SECRET_KEY and a funded sponsorFPC in the config profile document.
 */
import { parseArgs } from "node:util"
import { readFileSync, existsSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { STANDARD_PUBLIC_CHECKS_ADDRESS } from "@aztec/standard-contracts/public-checks/constants"
import {
  DEFAULT_CONTRACTS,
  Network,
  TESTNET_NODE_URL,
  AZTEC_NODE_URL,
  ContractService,
  NodeContractServiceStorage,
  AZTEC_NODE_API_KEY,
  createNode,
} from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { ensurePublicChecksPublished } from "../src/ensurePublicChecks.js"
import { getDeployAdminAccount } from "../src/adminAccount.js"
import dotenv from "dotenv"

dotenv.config()

const __dirname = dirname(fileURLToPath(import.meta.url))
/** Per-network default: the committed staging document, or the generated sandbox one. */
const DEFAULT_PROFILES: Partial<Record<string, string>> = {
  [Network.TESTNET]: resolve(__dirname, "../config-service/profiles/staging-v5.json"),
  [Network.SANDBOX]: resolve(__dirname, "../config-service/generated/sandbox.json"),
}

const { values } = parseArgs({
  options: {
    network: { type: "string", short: "n", default: Network.TESTNET },
    version: { type: "string", default: "0.0.3" },
    nodeUrl: { type: "string" },
    profile: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: true,
  allowPositionals: false,
})

if (values.help) {
  console.log(`Publish PublicChecks on an Aztec network.

Usage: pnpm publish:public-checks -n testnet --version 0.0.3

Options:
  -n, --network     sandbox | testnet | mainnet (default: testnet)
  --version         version slot for the local contract-service storage (default: 0.0.3)
  --nodeUrl         override node URL
  --profile         path to the config profile document (default per network)
`)
  process.exit(0)
}

const network = values.network as Network
const version = String(values.version)
const nodeUrl =
  (values.nodeUrl as string | undefined) ||
  (network === Network.TESTNET
    ? TESTNET_NODE_URL
    : network === Network.SANDBOX
      ? AZTEC_NODE_URL
      : undefined)
if (!nodeUrl) {
  throw new Error("--nodeUrl required for mainnet")
}
// Narrowed here at module scope: hoisted function bodies don't inherit the guard above.
const resolvedNodeUrl: string = nodeUrl

const adminSecretKey = process.env.ADMIN_SECRET_KEY
if (!adminSecretKey) {
  throw new Error("ADMIN_SECRET_KEY required")
}

async function main() {
  console.log(`Publishing PublicChecks on ${network} via ${nodeUrl}`)

  const profilePath = (values.profile as string) || DEFAULT_PROFILES[network]
  if (!profilePath) {
    throw new Error(`--profile required for ${network} — no default document exists for it`)
  }
  if (!existsSync(profilePath)) {
    throw new Error(`Config profile not found: ${profilePath}`)
  }
  const profile = JSON.parse(readFileSync(profilePath, "utf8")) as {
    current?: string
    versions?: Record<string, { contracts?: Record<string, { address?: string }> }>
  }
  const sponsorHex = profile.versions?.[profile.current ?? ""]?.contracts?.sponsorFPC?.address
  if (!sponsorHex) {
    throw new Error(`No sponsorFPC address in ${profilePath}'s current version`)
  }

  const node = createNode(resolvedNodeUrl, AZTEC_NODE_API_KEY)
  const nodeInfo = await node.getNodeInfo()
  const proverEnabled = Boolean(nodeInfo.realProofs) || network !== Network.SANDBOX
  const wallet = await ObsidionWalletBackend.create(node, { proverEnabled })

  ContractService.resetInstance()
  const storage = new NodeContractServiceStorage(version, network)
  // The sponsorFPC address below is the only one this script uses, so it writes its own ledger
  // rather than reaching for a registry, and takes no oxide overlay with it.
  const contractService = ContractService.getInstance(storage, wallet.node, wallet.pxe, network, {
    useHardcodedArtifact: true,
    source: "local-ledger",
    oxideEnvProfile: null,
  })
  await contractService.setContractAddress(
    DEFAULT_CONTRACTS.sponsorFPC,
    AztecAddress.fromStringUnsafe(sponsorHex),
  )
  await contractService.registerContractWithName(DEFAULT_CONTRACTS.sponsorFPC)
  const sponsorAddr = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
  if (!sponsorAddr) {
    throw new Error("sponsorFPC address unresolved after register")
  }
  const onChain = await node.getContract(sponsorAddr)
  if (!onChain) {
    throw new Error(`sponsorFPC ${sponsorAddr.toString()} not on chain`)
  }
  wallet.setOwnSponsorFPCAddress(sponsorAddr)
  console.log(`Using sponsorFPC ${sponsorAddr.toString()}`)

  const admin = await getDeployAdminAccount(wallet, Fr.fromString(adminSecretKey!))
  const from = admin.getAddress()
  console.log(`Admin: ${from.toString()}`)

  await ensurePublicChecksPublished(wallet, from)

  const published = await node.getContract(STANDARD_PUBLIC_CHECKS_ADDRESS)
  if (!published) {
    throw new Error("PublicChecks still missing after publish")
  }
  console.log("Done — PublicChecks is on chain")
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : err)
  process.exit(1)
})
