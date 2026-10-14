/**
 * Freezes a retired sandbox portal for frozen-source migration QA. `freeze()` snapshots the rollup's proven
 * checkpoint, so the script first waits until the user's funds are in a proven block: the L2 tip at start, or the
 * block of `--after-tx`. AZTEC_NODE_URL names the portal's rollup node.
 *
 * Usage:
 *   pnpm --filter @obsidion/sandbox-env oxide:sandbox:freeze-portal [--portal <address>] [--after-tx <L2 tx hash>]
 */
import { existsSync, readFileSync } from "fs"
import { fileURLToPath } from "url"
import { parseArgs } from "util"
import dotenv from "dotenv"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { TxHash } from "@aztec/stdlib/tx"
import { nodeDebug, waitForProvenBlock } from "@obsidion/e2e-harness/proven"
import { OxidePortalContract } from "@oxide/l1-contracts"
import { foundry } from "viem/chains"
import type { Hex } from "viem"
import { readSandboxManifest } from "./sandboxManifest.js"
import { MOCK_TEE_ENV_PATH, SANDBOX_HISTORIC_MANIFEST_PATH } from "./sandboxPaths.js"

const DEFAULT_L1_RPC_URL = "http://localhost:8545"
const DEFAULT_AZTEC_NODE_URL = "http://localhost:8080"
// The sandbox deployer owns every portal; it is also the relayer's key.
const DEFAULT_RELAYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
/** The relayer sends from the same key, so a send can lose the nonce race. */
const NONCE_RACE = /nonce too low|replacement transaction underpriced|already known/i

const env = (name: string, fallback = "") => process.env[name] || fallback

function retiredPortal(): string {
  const [entry] = readSandboxManifest(SANDBOX_HISTORIC_MANIFEST_PATH).deployments
  if (!entry) throw new Error(`${SANDBOX_HISTORIC_MANIFEST_PATH} names no retired portal`)
  return entry.portal
}

/** The mock enclave co-signs refunds only for the portal it was started for. */
function assertEnclaveBound(portal: string): void {
  if (!existsSync(MOCK_TEE_ENV_PATH))
    throw new Error(`mock TEE env not found at ${MOCK_TEE_ENV_PATH}`)
  const bound = dotenv.parse(readFileSync(MOCK_TEE_ENV_PATH)).PORTAL_ADDRESS || "no portal"
  if (bound.toLowerCase() !== portal.toLowerCase())
    throw new Error(
      `the mock TEE is bound to ${bound}, so it cannot co-sign a refund from ${portal}. ` +
        "Freeze the portal the sandbox first deployed.",
    )
}

export async function freezeSandboxPortal(options: {
  portal?: string
  afterTx?: string
}): Promise<void> {
  const portalAddress = options.portal ?? retiredPortal()
  assertEnclaveBound(portalAddress)
  const l1Client = createExtendedL1Client(
    [env("L1_RPC_URL", DEFAULT_L1_RPC_URL)],
    env("L1_PRIVATE_KEY", DEFAULT_RELAYER_KEY) as Hex,
    foundry,
  )
  const portal = new OxidePortalContract(l1Client, portalAddress as Hex)
  if (await portal.isFrozen()) {
    console.log(
      `Portal ${portalAddress} is already frozen at archive ${await portal.getFreezeArchive()}`,
    )
    return
  }

  const nodeUrl = env("AZTEC_NODE_URL", DEFAULT_AZTEC_NODE_URL)
  const node = createAztecNodeClient(nodeUrl)
  const rollupVersion = await portal.getRollupVersion()
  if (BigInt((await node.getNodeInfo()).rollupVersion) !== rollupVersion)
    throw new Error(
      `${nodeUrl} is not on portal ${portalAddress}'s rollup: set AZTEC_NODE_URL to its node`,
    )
  let target: number = await node.getBlockNumber()
  if (options.afterTx) {
    const receipt = await node.getTxReceipt(TxHash.fromString(options.afterTx))
    // A pending or unknown hash has no block, and freezing now would leave its funds out.
    if (receipt.blockNumber === undefined)
      throw new Error(`L2 tx ${options.afterTx} is ${receipt.status}, not mined; freeze once it is`)
    target = Number(receipt.blockNumber)
  }
  console.log(`Waiting until L2 block ${target} is proven...`)
  await waitForProvenBlock(node, nodeDebug(nodeUrl), target)

  for (let attempt = 1; ; attempt++) {
    try {
      await portal.freeze()
      break
    } catch (error) {
      if (attempt >= 3 || !NONCE_RACE.test(String(error))) throw error
      await new Promise((done) => setTimeout(done, 1_000))
    }
  }
  console.log(`Froze portal ${portalAddress} at archive ${await portal.getFreezeArchive()}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { "portal": { type: "string" }, "after-tx": { type: "string" } },
  })
  freezeSandboxPortal({ portal: values.portal, afterTx: values["after-tx"] }).catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
