import { parseArgs } from "node:util"
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { updateRegistrationController, updateResolver } from "@oxide/l1-contracts"
import { ensureSandboxResolver } from "./deploySandboxOxide.js"
import { readSandboxManifest, sandboxPortal, sandboxTuple } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const { values } = parseArgs({
  options: {
    manifestPath: { type: "string", default: SANDBOX_MANIFEST_PATH },
    portal: { type: "string" },
    l1RpcUrl: { type: "string", default: process.env.L1_RPC_URL || "http://localhost:8545" },
  },
})
const tuple = sandboxTuple(
  readSandboxManifest(values.manifestPath!),
  values.portal ?? sandboxPortal(),
)
const publicClient = createPublicClient({ chain: foundry, transport: http(values.l1RpcUrl) })
if ((await publicClient.getChainId()) !== 31337) {
  throw new Error("Sandbox cutover requires L1 chain 31337")
}
if (
  !tuple.registry ||
  !tuple.registrationController ||
  !tuple.sipaResolver ||
  !tuple.accountMetadataRegistry ||
  !tuple.forwardingTable ||
  !tuple.resolverGatewayUrl
) {
  throw new Error(
    "Sandbox cutover requires the registry, controller, resolver, metadata registry, forwarding table, and gateway",
  )
}
const account = privateKeyToAccount(
  (process.env.L1_PRIVATE_KEY ||
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80") as Hex,
)
const walletClient = createWalletClient({
  account,
  chain: foundry,
  transport: http(values.l1RpcUrl),
})
await updateRegistrationController(
  walletClient as any,
  publicClient as any,
  tuple.registry as Address,
  tuple.registrationController as Address,
)
await updateResolver(
  walletClient as any,
  publicClient as any,
  tuple.registry as Address,
  tuple.sipaResolver as Address,
)
await ensureSandboxResolver({
  l1RpcUrl: values.l1RpcUrl!,
  accountMetadataRegistry: tuple.accountMetadataRegistry as Address,
  forwardingTable: tuple.forwardingTable as Address,
  resolverGatewayUrl: tuple.resolverGatewayUrl,
  adoptingShared: true,
})
console.log(`Activated sandbox deployment ${tuple.forwardingTable}`)
