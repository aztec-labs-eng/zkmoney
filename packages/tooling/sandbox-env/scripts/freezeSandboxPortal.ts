/**
 * Freezes a retired sandbox portal for frozen-source migration QA. `freeze()` snapshots the rollup's proven
 * checkpoint, so the script first waits until the user's funds are in a proven block: the L2 tip at start, or the
 * block of `--after-tx`. AZTEC_NODE_URL names the portal's rollup node. A portal freezes only once its rollup is not
 * its registry's canonical one, so the script first makes a stand-in rollup canonical. The deployment's other bridges
 * freeze with it, also when it is already frozen.
 *
 * `--unprocessed-after <L1 tx>` leaves the portal deposit of that L1 transaction (a SIPA sweep, say) unprocessed:
 * it freezes before a checkpoint absorbs the deposit, then mines L1 past the deposit's finality, which the refund
 * classifier requires.
 *
 * Usage:
 *   pnpm --filter @obsidion/sandbox-env oxide:sandbox:freeze-portal [--portal <address>] [--after-tx <L2 tx hash>]
 *     [--unprocessed-after <L1 tx hash>]
 */
import { existsSync, readFileSync } from "fs"
import { fileURLToPath } from "url"
import { parseArgs } from "util"
import dotenv from "dotenv"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { nodeDebug, waitForProvenBlock } from "@obsidion/e2e-harness/proven"
import { makeRollupNonCanonical } from "@obsidion/sdk/test"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { resolveFreezeArchive } from "@oxide/oxide-client/archive_ref.js"
import { isAbsorbedAtFrozenTip } from "@oxide/oxide-client/deposit_refund_eligibility.js"
import { foundry } from "viem/chains"
import type { Hex } from "viem"
import { readSandboxManifest } from "./sandboxManifest.js"
import {
  MOCK_TEE_ENV_PATH,
  SANDBOX_HISTORIC_MANIFEST_PATH,
  SANDBOX_MANIFEST_PATH,
} from "./sandboxPaths.js"

const DEFAULT_L1_RPC_URL = "http://localhost:8545"
const DEFAULT_AZTEC_NODE_URL = "http://localhost:8080"
// The sandbox deployer owns every portal; it is also the relayer's key.
const DEFAULT_RELAYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
/** The relayer sends from the same key, so a send can lose the nonce race. */
const NONCE_RACE = /nonce too low|replacement transaction underpriced|already known/i
/** Anvil's default finality lag: 2 epochs of 32 slots. */
const FINALITY_BLOCKS = 64

const env = (name: string, fallback = "") => process.env[name] || fallback

function retiredPortal(): string {
  const [bridge] = readSandboxManifest(SANDBOX_HISTORIC_MANIFEST_PATH).deployments[0]?.bridges ?? []
  if (!bridge) throw new Error(`${SANDBOX_HISTORIC_MANIFEST_PATH} names no retired portal`)
  return bridge.portal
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
  unprocessedAfter?: string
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
    return freezeSiblings(l1Client, portalAddress)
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
  const unprocessed = options.unprocessedAfter
    ? await unprocessedDeposit(l1Client, portal, node, options.unprocessedAfter as Hex)
    : undefined
  console.log(`Waiting until L2 block ${target} is proven...`)
  await waitForProvenBlock(node, nodeDebug(nodeUrl), target)

  await racingRelayer(() =>
    makeRollupNonCanonical(l1Client, portal, env("L1_RPC_URL", DEFAULT_L1_RPC_URL)),
  )
  await racingRelayer(() => portal.freeze({ waitForReceipt: true }))
  console.log(`Froze portal ${portalAddress} at archive ${await portal.getFreezeArchive()}`)
  await freezeSiblings(l1Client, portalAddress)
  if (unprocessed) {
    await l1Client.request({
      method: "anvil_mine",
      params: [`0x${FINALITY_BLOCKS.toString(16)}`],
    } as never)
    const { checkpointEndBlockHeader } = await resolveFreezeArchive(portal, node)
    console.log(
      `Deposit ${unprocessed.leafIndex} is ${
        isAbsorbedAtFrozenTip(checkpointEndBlockHeader, unprocessed.leafIndex)
          ? "frozen"
          : "unprocessed"
      } at the freeze archive`,
    )
  }
}

/**
 * Freezes the other bridges of `portal`'s deployment. A live bridge of a deployment on a retired rollup fails the
 * wallet's old-funds check. The mock enclave refunds none of their funds.
 */
async function freezeSiblings(
  l1Client: ReturnType<typeof createExtendedL1Client>,
  portal: string,
): Promise<void> {
  const { deployments } = readSandboxManifest(SANDBOX_MANIFEST_PATH)
  const own = (address: string) => address.toLowerCase() === portal.toLowerCase()
  const deployment = deployments.find((d) => d.bridges.some((bridge) => own(bridge.portal)))
  if (deployment === undefined)
    throw new Error(`${SANDBOX_MANIFEST_PATH} has no bridge for portal ${portal}`)
  for (const bridge of deployment.bridges) {
    if (own(bridge.portal)) continue
    const sibling = new OxidePortalContract(l1Client, bridge.portal as Hex)
    if (await sibling.isFrozen()) continue
    await racingRelayer(() => sibling.freeze({ waitForReceipt: true }))
    console.log(
      `Froze portal ${bridge.portal} of the same deployment; the mock TEE refunds none of its funds`,
    )
  }
}

/** Retries a send from the relayer's key that lost the nonce race. */
async function racingRelayer<T>(send: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await send()
    } catch (error) {
      if (attempt >= 3 || !NONCE_RACE.test(String(error))) throw error
      await new Promise((done) => setTimeout(done, 1_000))
    }
  }
}

/** The portal deposit of an L1 transaction, which no checkpoint has absorbed yet. */
async function unprocessedDeposit(
  l1Client: ReturnType<typeof createExtendedL1Client>,
  portal: OxidePortalContract,
  node: ReturnType<typeof createAztecNodeClient>,
  txHash: Hex,
) {
  const receipt = await l1Client.getTransactionReceipt({ hash: txHash })
  const deposit = OxidePortalContract.parseDepositEvent(receipt, portal.address)
  if (!deposit) throw new Error(`L1 tx ${txHash} made no deposit into portal ${portal.address}`)
  if ((await node.getL1ToL2MessageMembershipWitness("latest", deposit.messageKey)) !== undefined)
    throw new Error(
      `A checkpoint already absorbed the deposit of ${txHash}; it can only freeze as a frozen deposit`,
    )
  return { leafIndex: deposit.leafIndex }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      "portal": { type: "string" },
      "after-tx": { type: "string" },
      "unprocessed-after": { type: "string" },
    },
  })
  freezeSandboxPortal({
    portal: values.portal,
    afterTx: values["after-tx"],
    unprocessedAfter: values["unprocessed-after"],
  }).catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
