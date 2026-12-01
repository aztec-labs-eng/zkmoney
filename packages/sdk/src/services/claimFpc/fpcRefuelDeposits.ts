import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import { computeFeeJuiceMessageNullifier } from "@aztec-labs/stdlib/messaging"
import { computeSecretHash, siloNullifier } from "@aztec-labs/stdlib/hash"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import type { BlockTag } from "@aztec-labs/stdlib/block"
import { MAX_RPC_LEN } from "@aztec-labs/stdlib/interfaces/api-limit"
import { chunk } from "@aztec-labs/foundation/collection"
import { createLogger } from "@aztec-labs/foundation/log"
import { parseAbiItem, type Hex, type PublicClient } from "viem"
import { chunkedContractEvents } from "../helpers/l1Logs.js"

/** The most L1 blocks one scan reads. Without a scan floor, a scan reads the last ones. */
export const SCAN_BLOCKS = 50_000n

/** Where an FPC's next scan starts: a block of one fee juice portal's L1 logs. */
export type RefuelCursor = { portal: string; block: bigint }

/**
 * Finds the oldest claimable skim deposit to an FPC. A deposit stays claimable however old it is,
 * so a scan without a cursor starts at the scan floor. The cursor a scan returns is the oldest
 * deposit it read that is not consumed at the finalized L2 block, or else the block after the last
 * one it read. It never passes the finalized L1 block, so a reorg on either chain can't hide a
 * deposit behind it.
 */
export class FpcRefuelDeposits {
  constructor(
    private readonly l1: Pick<PublicClient, "getBlockNumber" | "getBlock" | "getContractEvents">,
    private readonly node: Pick<
      AztecNode,
      | "getNodeInfo"
      | "getProtocolContractAddresses"
      | "findLeavesIndexes"
      | "getL1ToL2MessageIndex"
      | "getBlockData"
    >,
    private readonly scanFloor: () => Promise<bigint | undefined>,
  ) {}

  /**
   * Scans up to `SCAN_BLOCKS` blocks from `cursor`, which a new portal's scan ignores. The scan
   * returns no cursor when it started at neither a cursor nor the floor. `claimSecret` is read only
   * when the scan finds a deposit to the FPC.
   */
  async scan(
    fpc: AztecAddress,
    claimSecret: () => Promise<Fr>,
    cursor?: RefuelCursor,
  ): Promise<{ deposit?: RefuelDeposit; cursor?: RefuelCursor }> {
    const [head, finalized, nodeInfo] = await Promise.all([
      this.l1.getBlockNumber({ cacheTime: 0 }),
      this.l1.getBlock({ blockTag: "finalized" }),
      this.node.getNodeInfo(),
    ])
    const portal = nodeInfo.l1ContractAddresses.feeJuicePortalAddress.toString().toLowerCase()
    const start = await this.startOf(portal, cursor)
    const fromBlock = start ?? (head > SCAN_BLOCKS ? head - SCAN_BLOCKS + 1n : 0n)
    const windowEnd = fromBlock + SCAN_BLOCKS - 1n
    const toBlock = windowEnd < head ? windowEnd : head
    const logs = await this.depositLogs(portal, fpc, fromBlock, toBlock)

    const deposits = logs.length ? await this.skimDeposits(logs, claimSecret) : []
    const nullifiers = deposits.map((deposit) => deposit.nullifier)
    const [atFinalized, atLatest] = await Promise.all([
      this.consumed(nullifiers, "finalized"),
      this.consumed(nullifiers, "latest"),
    ])

    const open = deposits.find((_, i) => !atFinalized[i])?.blockNumber ?? toBlock + 1n
    const capped = open < finalized.number + 1n ? open : finalized.number + 1n
    // A fallback scan can start after the oldest open deposit, so it returns no cursor.
    const next = start === undefined ? undefined : { portal, block: capped }

    const candidate = deposits.find((_, i) => !atLatest[i])
    // Blocks insert messages in Inbox order, so no deposit after an unready one is ready.
    if (!candidate || !(await isL1ToL2MessageReady(this.node, candidate.messageHash))) {
      return { cursor: next }
    }
    return {
      deposit: { amount: candidate.amount, leafIndex: candidate.leafIndex },
      cursor: next,
    }
  }

  private async startOf(portal: string, cursor?: RefuelCursor): Promise<bigint | undefined> {
    if (cursor?.portal === portal) return cursor.block
    const floor = await this.scanFloor()
    if (floor === undefined) log.warn(`no scan floor, scanning the last ${SCAN_BLOCKS} blocks`)
    return floor
  }

  private async depositLogs(portal: string, fpc: AztecAddress, fromBlock: bigint, toBlock: bigint) {
    if (fromBlock > toBlock) return []
    const logs = await chunkedContractEvents(
      this.l1,
      {
        address: portal as Hex,
        abi: [DEPOSIT_TO_AZTEC_PUBLIC],
        eventName: "DepositToAztecPublic",
        args: { to: fpc.toString() as Hex },
      },
      fromBlock,
      toBlock,
    )
    return logs as DepositLog[]
  }

  /** Only skim deposits carry the hash of the FPC's claim secret, so only they can be refueled. */
  private async skimDeposits(logs: DepositLog[], claimSecret: () => Promise<Fr>) {
    const [secret, { feeJuice }] = await Promise.all([
      claimSecret(),
      this.node.getProtocolContractAddresses(),
    ])
    const secretHash = await computeSecretHash(secret)
    const skimSecretHash = secretHash.toString().toLowerCase()
    const isSkim = (entry: DepositLog): entry is SkimLog =>
      entry.args.amount !== undefined &&
      entry.args.key !== undefined &&
      entry.args.index !== undefined &&
      entry.args.secretHash?.toLowerCase() === skimSecretHash
    return Promise.all(
      logs.filter(isSkim).map(async ({ blockNumber, args }) => {
        const messageHash = Fr.fromHexString(args.key)
        const messageNullifier = await computeFeeJuiceMessageNullifier(messageHash, secret)
        return {
          blockNumber,
          amount: args.amount,
          leafIndex: args.index,
          messageHash,
          // The tree holds the nullifier siloed by the consuming contract (the canonical FeeJuice).
          nullifier: await siloNullifier(feeJuice, messageNullifier),
        }
      }),
    )
  }

  /** Whether the chain at `block` holds each nullifier. */
  private async consumed(nullifiers: Fr[], block: BlockTag): Promise<boolean[]> {
    const found = await Promise.all(
      chunk(nullifiers, MAX_RPC_LEN).map((batch) =>
        this.node.findLeavesIndexes(block, MerkleTreeId.NULLIFIER_TREE, batch),
      ),
    )
    return found.flat().map((leaf) => leaf !== undefined)
  }
}

/** A skim deposit `refuel` can consume. */
type RefuelDeposit = {
  amount: bigint
  leafIndex: bigint
}

type DepositLog = {
  blockNumber: bigint
  args: { amount?: bigint; secretHash?: Hex; key?: Hex; index?: bigint }
}

type SkimLog = DepositLog & { args: { amount: bigint; key: Hex; index: bigint } }

const log = createLogger("wallet-sdk:fpc-refuel")

const DEPOSIT_TO_AZTEC_PUBLIC = parseAbiItem(
  "event DepositToAztecPublic(bytes32 indexed to, uint256 amount, bytes32 secretHash, bytes32 key, uint256 index)",
)
