import { OperationExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { LegacyOperationExecutorAbi } from "@obsidion/l1-contracts/legacy_operation_executor.js"
import {
  estimateL1OperationFeeValues,
  readOperationExecutorVersion,
  simulateL1Operation,
} from "@obsidion/app-client/l1_operation_quote.js"
import type { BroadcastL1Operation } from "@obsidion/l1-contracts/l1_operation_calldata.js"
import { decodeFunctionResult, numberToHex, type Address, type Hex, type PublicClient } from "viem"
import { findBalanceOfSlot, mappingSlot } from "./balanceSlot.js"

/** The relayer's quote for an L1 operation, and the tip that clears it. Amounts are payout-token units. */
export interface RelayerTipEstimate {
  /** What the operation commits to paying whoever runs it. */
  relayerTip: bigint
  /** What the relayer's `minPayout` demands for this exact transaction now. */
  minPayout: bigint
  /** Gas the transaction used in the simulation, after refunds. */
  gasUsed: bigint
  /** The max fee per gas the relayer would send with, wei. */
  maxFeePerGas: bigint
  /** Payout-token units that one ETH is worth. */
  tokenWeiPerEth: bigint
  /** The base fee the quote was simulated at, wei. */
  baseFee: bigint
  /** The priority fee the relayer would sign, wei. */
  priorityFee: bigint
}

/**
 * The sweep reverts in the executor's simulation, so the relayer would not send it. A read that
 * does not complete throws its own error instead, since it says nothing about the sweep.
 */
export class RevertingSweepError extends Error {
  constructor(message: string, cause: Error) {
    super(message, { cause })
    this.name = "RevertingSweepError"
  }
}

/**
 * Runs a rotation's deploy-and-sweep as the relayer will send it, with the SIPA given `funding` of
 * the token by storage override, and answers the executor's payout. Throws `RevertingSweepError`
 * when the sweep reverts. It does not ask whether the payout covers the relayer's gas.
 */
export async function simulateBackupSweep(
  client: Pick<
    PublicClient,
    "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks" | "getCode" | "readContract"
  >,
  args: {
    operation: BroadcastL1Operation
    executor: Address
    /** Whoever sends the operation in the simulation; any address. */
    sender: Address
    sipa: Address
    token: Address
    /** The token the SIPA holds when it is swept. */
    funding: bigint
  },
): Promise<bigint> {
  const { executor, sender } = args
  const operation = {
    target: args.operation.target.toString() as Address,
    calldata: `0x${args.operation.calldata.toString("hex")}` as Hex,
    payoutToken: args.operation.payoutToken.toString() as Address,
  }
  const [version, balanceOfSlot, quoteBlock] = await Promise.all([
    readOperationExecutorVersion(client, executor),
    findBalanceOfSlot(client, args.token),
    client.getBlock({ blockTag: "latest" }),
  ])
  const run = await simulateL1Operation(client, {
    executor,
    executorVersion: version,
    sender,
    operation,
    feeValues: await estimateL1OperationFeeValues(client, quoteBlock),
    minPayout: 0n,
    quoteBlock,
    stateOverrides: [
      {
        address: args.token,
        stateDiff: [
          {
            slot: mappingSlot(args.sipa, balanceOfSlot),
            value: numberToHex(args.funding, { size: 32 }),
          },
        ],
      },
    ],
  })
  if (run.status === "failure") {
    throw new RevertingSweepError(`The backup sweep does not run: ${run.error.message}`, run.error)
  }
  return decodeFunctionResult({
    abi: version === "legacy" ? LegacyOperationExecutorAbi : OperationExecutorAbi,
    functionName: "execute",
    data: run.data,
  }) as bigint
}
