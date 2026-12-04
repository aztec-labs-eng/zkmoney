// The light node reads L1's Inbox when it builds a block. A block that fails after that read must leave the
// messages for the next block, or they never reach the L1-to-L2 message tree.
import { InboxContract } from "@aztec-labs/ethereum/contracts"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Tx } from "@aztec-labs/stdlib/tx"
import { createPublicClient, createWalletClient, http, parseAbi } from "viem"
import { foundry } from "viem/chains"
import { describe, expect, it } from "vitest"
import { lightWorld } from "./lightnode/snapshots.js"
import type { World } from "./lightnode/world.js"

const ALICE = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
const INBOX_ABI = parseAbi([
  "function sendL2Message((bytes32 actor, uint256 version) _recipient, bytes32 _content, bytes32 _secretHash) returns (bytes32, uint256)",
])

describe.skipIf(!lightWorld())("light node inbox scan", () => {
  it("takes a message into a later block when the block that read it fails", async () => {
    const world = lightWorld() as World
    const inbox = world.l1.fixture.addresses.inboxAddress!
    const transport = http(world.l1Url)
    const wallet = createWalletClient({ chain: foundry, transport, account: ALICE })
    const client = createPublicClient({ chain: foundry, transport })
    const hash = await wallet.writeContract({
      address: inbox,
      abi: INBOX_ABI,
      functionName: "sendL2Message",
      args: [
        { actor: Fr.random().toString(), version: BigInt(world.l1.fixture.rollupVersion) },
        Fr.random().toString(),
        Fr.random().toString(),
      ],
    })
    const { blockNumber } = await client.waitForTransactionReceipt({ hash })
    const [sent] = await new InboxContract(client as never, inbox).getMessageSentEvents(
      blockNumber,
      blockNumber,
    )
    const leaf = sent!.args.leaf

    // A tx the public processor rejects fails its block after the Inbox read.
    const build = (world.node as unknown as { build(tx: Tx): Promise<void> }).build
    await expect(build(Tx.random())).rejects.toThrow()

    expect(await world.node.getL1ToL2MessageMembershipWitness("latest", leaf)).toBeDefined()
  })
})
