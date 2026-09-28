// One-off: the three provider-compatibility reads against a deployed L1 RPC (hash-pinned eth_call
// at a canonical hash, at a hash the provider does not hold, and the `finalized` tag).
// Usage: tsx scripts/checkRollupReads.ts <l1RpcUrl> <portal> <l1ChainId>
import { createPublicClient, http, type Hex } from "viem"
import { readPortalChainIdentity } from "../src/oxide/portalIdentity.js"
import { RollupReadError, readL1Block, readRollupStatus } from "../src/node/rollupObservation.js"

const [rpcUrl, portal, chainId] = process.argv.slice(2)
if (!rpcUrl || !portal || !chainId) throw new Error("usage: <l1RpcUrl> <portal> <l1ChainId>")

const client = createPublicClient({ transport: http(rpcUrl, { batch: true }) })
const identity = await readPortalChainIdentity(client, portal as Hex, Number(chainId))
const rollup = identity.rollupAddress as Hex
console.log("rollup", rollup)

const latest = await readL1Block(client, "latest")
console.log("latest", latest.number, latest.hash)
console.log(
  "status pinned to latest hash:",
  await readRollupStatus(client, rollup, { l1Block: latest }),
)

const finalized = await readL1Block(client, "finalized")
console.log("finalized", finalized.number, finalized.hash)
console.log(
  "status pinned to finalized hash:",
  await readRollupStatus(client, rollup, { l1Block: finalized }),
)

const bogus = { ...latest, hash: ("0x" + "7".repeat(64)) as Hex }
try {
  await readRollupStatus(client, rollup, { l1Block: bogus })
  console.log("UNEXPECTED: a pin at an unknown hash answered")
} catch (err) {
  const refused = err instanceof RollupReadError && err.pinRefused
  console.log(
    "pin at an unknown hash:",
    refused ? "refused (pinRefused)" : `other error: ${String(err)}`,
  )
}
