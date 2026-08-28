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
 * Requires ADMIN_SECRET_KEY and a funded sponsorFPC in deployed-contracts.json.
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
/** Sandbox slots live in the gitignored overlay, not the tracked ledger. */
const defaultRegistryFor = (network: string): string =>
  resolve(
    __dirname,
    network === Network.SANDBOX
      ? "../address-registry/deployed-contracts.sandbox.json"
      : "../address-registry/deployed-contracts.json",
  )

const { values } = parseArgs({
  options: {
    network: { type: "string", short: "n", default: Network.TESTNET },
    version: { type: "string", default: "0.0.3" },
    nodeUrl: { type: "string" },
    registryPath: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: false,
  allowPositionals: false,
})

if (values.help) {
  console.log(`Publish PublicChecks on an Aztec network.

Usage: pnpm publish:public-checks -n testnet --version 0.0.3

Options:
  -n, --network     sandbox | testnet | mainnet (default: testnet)
  --version         registry version for sponsorFPC lookup (default: 0.0.3)
  --nodeUrl         override node URL
  --registryPath    path to deployed-contracts.json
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

const adminSecretKey = process.env.ADMIN_SECRET_KEY
if (!adminSecretKey) {
  throw new Error("ADMIN_SECRET_KEY required")
}

async function main() {
  console.log(`Publishing PublicChecks on ${network} via ${nodeUrl}`)

  const registryPath = (values.registryPath as string) || defaultRegistryFor(network)
  if (!existsSync(registryPath)) {
    throw new Error(`Registry not found: ${registryPath}`)
  }
  const registry = JSON.parse(readFileSync(registryPath, "utf8"))
  const sponsorHex = registry?.[version]?.sponsorFPC?.address?.[network]
  if (!sponsorHex) {
    throw new Error(`No sponsorFPC for ${version}/${network} in ${registryPath}`)
  }

  const node = createNode(nodeUrl, AZTEC_NODE_API_KEY)
  const nodeInfo = await node.getNodeInfo()
  const proverEnabled = Boolean(nodeInfo.realProofs) || network !== Network.SANDBOX
  const wallet = await ObsidionWalletBackend.create(node, { proverEnabled })

  ContractService.resetInstance()
  const storage = new NodeContractServiceStorage(version, network)
  const contractService = ContractService.getInstance(
    storage,
    wallet.node,
    wallet.pxe,
    network,
    { useHardcodedArtifact: true },
    "",
  )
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
