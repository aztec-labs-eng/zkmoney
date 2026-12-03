import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import { computeSecretHash } from "@aztec-labs/stdlib/hash"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import type { BlockTag } from "@aztec-labs/stdlib/block"
import { MAX_RPC_LEN } from "@aztec-labs/stdlib/interfaces/api-limit"
import { FeeJuicePortalAbi } from "@aztec-foundation/l1-artifacts/FeeJuicePortalAbi"
import { chunk } from "@aztec-labs/foundation/collection"
import {
  chunkedContractEvents,
  claimFpcRefuelFees,
  getBlockBaseMaxFees,
  type FpcRefuelService,
  type FpcRefuelTarget,
  type RefuelDeposit,
} from "@obsidion/sdk"
import type { Hex, PublicClient } from "viem"
import { logger } from "../../utils/logger"
import type { FpcRefuelCursor } from "./fpcRefuelCursors"

/** The most L1 blocks one scan reads. Without a scan floor, a scan reads the last ones. */
export const SCAN_BLOCKS = 50_000n

/**
 * Finds the oldest skim deposit to an FPC that is worth claiming now. A deposit stays claimable
 * however old it is, so a scan without a cursor starts at the scan floor. The cursor a scan returns
 * is the oldest such deposit it read that is not consumed at the finalized L2 block, or else the
 * block after the last one it read. It never passes the finalized L1 block, so a reorg on either
 * chain can't hide a deposit behind it.
 */
export class FpcRefuelDeposits {
  constructor(
    private readonly l1: Pick<PublicClient, "getBlockNumber" | "getBlock" | "getContractEvents">,
    private readonly node: Pick<
      AztecNode,
      | "getNodeInfo"
      | "findLeavesIndexes"
      | "getL1ToL2MessageIndex"
      | "getBlockData"
      | "getCurrentMinFees"
    >,
    /** The FPC's refuel config and the nullifiers its claims leave. */
    private readonly claims: Pick<FpcRefuelService, "refuelConfig" | "claimNullifiers">,
    private readonly options: {
      /** The first L1 block a deposit to the FPC can be in; undefined when unknown. */
      scanFloor: () => Promise<bigint | undefined>
    },
  ) {}

  /**
   * Scans up to `SCAN_BLOCKS` blocks from `cursor`, which a new portal's scan ignores. The scan
   * returns no cursor when it started at neither a cursor nor the floor. The FPC's config and the
   * base fee are read only when the scan finds a deposit to it.
   */
  async scan(
    fpc: FpcRefuelTarget,
    cursor?: FpcRefuelCursor,
  ): Promise<{ deposit?: RefuelDeposit; cursor?: FpcRefuelCursor }> {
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
    const logs = await this.depositLogs(portal, fpc.address, fromBlock, toBlock)

    const deposits = logs.length ? await this.refuelable(fpc, logs) : []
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
      deposit: {
        amount: candidate.amount,
        leafIndex: candidate.leafIndex,
        maxFeesPerGas: candidate.maxFeesPerGas,
      },
      cursor: next,
    }
  }

  private async startOf(portal: string, cursor?: FpcRefuelCursor): Promise<bigint | undefined> {
    if (cursor?.portal === portal) return cursor.block
    const floor = await this.options.scanFloor()
    if (floor === undefined) {
      logger.warn(`[fpc-refuel] no scan floor, scanning the last ${SCAN_BLOCKS} blocks`)
    }
    return floor
  }

  private async depositLogs(portal: string, fpc: AztecAddress, fromBlock: bigint, toBlock: bigint) {
    if (fromBlock > toBlock) return []
    const logs = await chunkedContractEvents(
      this.l1,
      {
        address: portal as Hex,
        abi: FeeJuicePortalAbi,
        eventName: "DepositToAztecPublic",
        args: { to: fpc.toString() as Hex },
      },
      fromBlock,
      toBlock,
    )
    return logs as DepositLog[]
  }

  /**
   * The deposits worth claiming now, each with the fee-per-gas its `refuel` declares. Only skim
   * deposits carry the hash of the FPC's claim secret, and `refuel` caps its fee at the deposit it
   * claims, so a deposit is worth claiming when it can pay for its claim at the market fee, or at
   * the FPC's fee-per-gas (`claimFpcRefuelFees`). No other deposit holds the cursor: a scan that
   * passes a deposit while the base fee is too high for it leaves it to a wallet that scans later.
   */
  private async refuelable(fpc: FpcRefuelTarget, logs: DepositLog[]) {
    const [{ claimSecret: secret, maxFeesPerGas: fpcFees }, baseFees] = await Promise.all([
      this.claims.refuelConfig(fpc),
      getBlockBaseMaxFees(this.node),
    ])
    const skimSecretHash = (await computeSecretHash(secret)).toString().toLowerCase()
    const skims = logs.filter(
      (entry): entry is SkimLog =>
        entry.args.amount !== undefined &&
        entry.args.key !== undefined &&
        entry.args.index !== undefined &&
        entry.args.secretHash?.toLowerCase() === skimSecretHash,
    )
    const claimable = skims.flatMap(({ blockNumber, args }) => {
      const maxFeesPerGas = claimFpcRefuelFees(args.amount, fpcFees, baseFees)
      return maxFeesPerGas ? [{ blockNumber, args, maxFeesPerGas }] : []
    })
    const messageHashes = claimable.map(({ args }) => Fr.fromHexString(args.key))
    const nullifiers = await this.claims.claimNullifiers(secret, messageHashes)
    return claimable.map(({ blockNumber, args, maxFeesPerGas }, i) => ({
      blockNumber,
      amount: args.amount,
      leafIndex: args.index,
      maxFeesPerGas,
      messageHash: messageHashes[i]!,
      nullifier: nullifiers[i]!,
    }))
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

type DepositLog = {
  blockNumber: bigint
  args: { amount?: bigint; secretHash?: Hex; key?: Hex; index?: bigint }
}

type SkimLog = DepositLog & { args: { amount: bigint; key: Hex; index: bigint } }
