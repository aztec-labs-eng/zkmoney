/**
 * L1 inbox membership path for `refundUnprocessedDeposit` — mirrors oxide's e2e
 * `buildInboxSiblingPath` (which lives in end-to-end test-utils, NOT oxide-client): read the
 * deposit checkpoint's `MessageSent` leaves off the Inbox and rebuild the sha subtree. Test-side
 * helper, vendored into the v4 exit subprocess; the mobile pipeline picks its production source
 * when the deposit exit-unit lands. Source-compatible with both pins: the leaf field is `leaf`
 * (v4) or `hash` (newer), and events are ranged-fetched then filtered by checkpoint.
 */
import { L1_TO_L2_MSG_SUBTREE_HEIGHT } from "@aztec/constants"
import { InboxContract } from "@aztec/ethereum/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { MerkleTreeCalculator, shaMerkleHash } from "@aztec/foundation/trees"

const SUBTREE_SIZE = 1n << BigInt(L1_TO_L2_MSG_SUBTREE_HEIGHT)

export async function buildInboxSiblingPath(
  inbox: InboxContract,
  messageLeafIndex: bigint,
): Promise<Fr[]> {
  const subtreeIndex = Number(messageLeafIndex % SUBTREE_SIZE)
  const checkpointNumber = messageLeafIndex / SUBTREE_SIZE + 1n

  const toBlock = await (inbox.client as any).getBlockNumber()
  const logs = (await inbox.getMessageSentEvents(0n, BigInt(toBlock))).filter(
    (log: any) => BigInt(log.args.checkpointNumber) === checkpointNumber,
  )
  const leaves = logs
    .sort((a: any, b: any) => Number(a.args.index - b.args.index))
    .map((log: any) => {
      const leaf = log.args.leaf ?? log.args.hash
      return (typeof leaf === "string" ? Fr.fromString(leaf) : leaf).toBuffer()
    })

  const calculator = await MerkleTreeCalculator.create(L1_TO_L2_MSG_SUBTREE_HEIGHT, undefined, (l, r) =>
    Promise.resolve(shaMerkleHash(l, r)),
  )
  const tree = await calculator.computeTree(leaves)
  return tree.getSiblingPath(subtreeIndex).map((buf: Buffer) => Fr.fromBuffer(buf))
}
