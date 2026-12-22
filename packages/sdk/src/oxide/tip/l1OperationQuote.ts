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

export interface RelayerTipEstimate {
  relayerTip: bigint
  minPayout: bigint
  gasUsed: bigint
  maxFeePerGas: bigint
  tokenWeiPerEth: bigint
  baseFee: bigint
  priorityFee: bigint
}

export class RevertingSweepError extends Error {
  constructor(message: string, cause: Error) {
    super(message, { cause })
    this.name = "RevertingSweepError"
  }
}

export async function simulateBackupSweep(
  client: Pick<
    PublicClient,
    "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks" | "getCode" | "readContract"
  >,
  args: {
    operation: BroadcastL1Operation
    executor: Address
    sender: Address
    sipa: Address
    token: Address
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
