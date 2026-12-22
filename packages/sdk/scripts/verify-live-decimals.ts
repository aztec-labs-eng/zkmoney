import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { extractPinnedOxideEnvTuple, getHardcodedArtifact } from "@obsidion/contracts"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { createPublicClient, http } from "viem"
import type { Address } from "viem"
import { sepolia } from "viem/chains"

const MANIFEST_URL =
  process.env.OXIDE_MANIFEST_URL ?? "https://d1g9k2awa2mp7i.cloudfront.net/staging.v4.json"
const PORTAL = process.env.OXIDE_PORTAL

const EXPECTED_DECIMALS = 18

const DECIMALS_ABI = [
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint8" }],
  },
] as const

async function readL1Decimals(token: Address): Promise<number> {
  const rpcUrl = process.env.SEPOLIA_RPC_URL
  if (!rpcUrl) {
    throw new Error(
      "missing SEPOLIA_RPC_URL — pass a keyed endpoint, not the repo's rate-limited default",
    )
  }
  const client = createPublicClient({ chain: sepolia, transport: http(rpcUrl) })
  const decimals = await client.readContract({
    address: token,
    abi: DECIMALS_ABI,
    functionName: "decimals",
  })
  return Number(decimals)
}

async function readL2Decimals(l2Token: string): Promise<number> {
  const nodeUrl = process.env.AZTEC_NODE_URL
  if (!nodeUrl) throw new Error("missing AZTEC_NODE_URL — the node staging's L2 runs on")
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken)
  const slot = artifact.storageLayout.decimals?.slot
  if (!slot) {
    throw new Error("oxideToken artifact exposes no `decimals` storage slot — layout drift")
  }
  const node = createAztecNodeClient(nodeUrl)
  const raw = await node.getPublicStorageAt("latest", AztecAddress.fromStringUnsafe(l2Token), slot)
  return Number(raw.toBigInt())
}

async function main(): Promise<void> {
  if (!PORTAL) throw new Error("missing OXIDE_PORTAL — the manifest is pinned by portal")
  const res = await fetch(MANIFEST_URL)
  if (!res.ok) {
    throw new Error(`manifest fetch failed: HTTP ${res.status} (${MANIFEST_URL})`)
  }
  const { tuple } = extractPinnedOxideEnvTuple(await res.json(), { portal: PORTAL })
  console.log(`[verify-live-decimals] manifest=${MANIFEST_URL} portal=${PORTAL}`)
  console.log(`[verify-live-decimals] L1 token=${tuple.token} L2 l2Token=${tuple.l2Token}`)

  const [l1Decimals, l2Decimals] = await Promise.all([
    readL1Decimals(tuple.token as Address),
    readL2Decimals(tuple.l2Token),
  ])
  console.log(
    `[verify-live-decimals] L1 decimals=${l1Decimals} L2 decimals=${l2Decimals} ` +
      `(expected ${EXPECTED_DECIMALS})`,
  )

  const failures: string[] = []
  if (l1Decimals !== EXPECTED_DECIMALS) {
    failures.push(`L1 token ${tuple.token} reports ${l1Decimals}, not ${EXPECTED_DECIMALS}`)
  }
  if (l2Decimals !== EXPECTED_DECIMALS) {
    failures.push(`L2 token ${tuple.l2Token} reports ${l2Decimals}, not ${EXPECTED_DECIMALS}`)
  }
  if (failures.length > 0) {
    console.error("[verify-live-decimals] GATE FAILED — the flat-18 flip is UNSAFE to merge:")
    for (const failure of failures) console.error(`  - ${failure}`)
    process.exit(1)
  }
  console.log(
    "[verify-live-decimals] GATE PASSED — live staging L1 and L2 both report 18-dec; " +
      "the flat-18 flip is safe to merge.",
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
