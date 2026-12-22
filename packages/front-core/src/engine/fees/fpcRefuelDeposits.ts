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

export const SCAN_BLOCKS = 50_000n

const WAIT_BLOCKS = SCAN_BLOCKS / 2n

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
    private readonly claims: Pick<FpcRefuelService, "refuelConfig" | "claimNullifiers">,
    private readonly options: {
      scanFloor: () => Promise<bigint | undefined>
    },
  ) {}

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

    const deposits = logs.length ? await this.waiting(fpc, logs, head) : []
    const nullifiers = deposits.map((deposit) => deposit.nullifier)
    const [atFinalized, atLatest] = await Promise.all([
      this.consumed(nullifiers, "finalized"),
      this.consumed(nullifiers, "latest"),
    ])

    const open = deposits.find((_, i) => !atFinalized[i])?.blockNumber ?? toBlock + 1n
    const capped = open < finalized.number + 1n ? open : finalized.number + 1n
    const next = start === undefined ? undefined : { portal, block: capped }

    const candidate = deposits.find((deposit, i) => deposit.maxFeesPerGas && !atLatest[i])
    if (
      !candidate?.maxFeesPerGas ||
      !(await isL1ToL2MessageReady(this.node, candidate.messageHash))
    ) {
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

  private async waiting(fpc: FpcRefuelTarget, logs: DepositLog[], head: bigint) {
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
    const waiting = skims
      .map(({ blockNumber, args }) => ({
        blockNumber,
        args,
        maxFeesPerGas: claimFpcRefuelFees(args.amount, fpcFees, baseFees),
      }))
      .filter((deposit) => deposit.maxFeesPerGas || deposit.blockNumber + WAIT_BLOCKS > head)
    const messageHashes = waiting.map(({ args }) => Fr.fromHexString(args.key))
    const nullifiers = await this.claims.claimNullifiers(secret, messageHashes)
    return waiting.map(({ blockNumber, args, maxFeesPerGas }, i) => ({
      blockNumber,
      amount: args.amount,
      leafIndex: args.index,
      maxFeesPerGas,
      messageHash: messageHashes[i]!,
      nullifier: nullifiers[i]!,
    }))
  }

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
