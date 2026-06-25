/**
 * Diagnostic: is a given L1→L2 message hash consumable on the L2 node?
 *
 * Mirrors what `L2Claimer.waitForMessageConsumable` polls on every tick —
 * useful for triaging "the relayer has been Waiting for L1→L2 message... for
 * N minutes" without SSM'ing into the host or grepping logs.
 *
 * Usage:
 *   pnpm tsx scripts/checkL1ToL2Message.ts <messageHash> [nodeUrl]
 *
 * Example:
 *   pnpm tsx scripts/checkL1ToL2Message.ts \
 *     0x00aa9e20f2f67c9ecb59f0f15e3f678d623b7576bc4ce8d56740228460bfd5eb \
 *     https://v4.testnet.rpc.aztec-labs.com/
 *
 * Defaults nodeUrl to $AZTEC_NODE_URL, then https://v4.testnet.rpc.aztec-labs.com/.
 *
 * Output:
 *   - The message's inbox checkpoint number (undefined = not in inbox yet).
 *   - The L2 node's latest block + checkpoint number.
 *   - Whether the relayer's `isL1ToL2MessageReady` would return true.
 */

import { Fr } from "@aztec/aztec.js/fields"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"

async function main(): Promise<void> {
  const [hashArg, nodeUrlArg] = process.argv.slice(2)
  if (!hashArg) {
    console.error("Usage: tsx scripts/checkL1ToL2Message.ts <messageHash> [nodeUrl]")
    process.exit(2)
  }

  const nodeUrl = nodeUrlArg ?? process.env.AZTEC_NODE_URL ?? "https://v4.testnet.rpc.aztec-labs.com/"
  const messageHash = Fr.fromString(hashArg)

  console.log(`Node:         ${nodeUrl}`)
  console.log(`Message hash: ${messageHash.toString()}`)
  console.log()

  const node = createAztecNodeClient(nodeUrl)

  // Two underlying RPCs — mirrors aztec.js's isL1ToL2MessageReady internals
  // but logs each piece so a `ready=false` result is diagnosable.
  const [checkpoint, latestBlock] = await Promise.all([
    node.getL1ToL2MessageCheckpoint(messageHash),
    node.getBlock("latest"),
  ])

  const latestBlockNumber = latestBlock?.number

  console.log(`Inbox checkpoint:  ${checkpoint ?? "(undefined — message not in inbox)"}`)
  console.log(`Latest L2 block:   ${latestBlockNumber ?? "(no block)"}`)
  console.log()

  const ready = await isL1ToL2MessageReady(node, messageHash)
  console.log(`Ready to consume:  ${ready}`)

  if (!ready) {
    if (checkpoint === undefined) {
      console.log()
      console.log("Diagnosis: the L2 node has not observed this message hash in the L1")
      console.log("           inbox. Either the L1 tx hasn't been picked up by the")
      console.log("           sequencer yet (wait), or the hash computed by the relayer")
      console.log("           does not match what the L1 portal actually emitted")
      console.log("           (compare against the on-chain MessageSent event).")
    }
  }
}

main().catch((err) => {
  console.error("Failed:", err)
  process.exit(1)
})
