import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import {
  encodeMultiStepRecover,
  multiStepRecoveryDigest,
} from "@obsidion/l1-contracts/multi_step/index.js"
import type { WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
import { encodeFunctionData, type Address, type Hash, type Hex, type PublicClient } from "viem"
import { callSimulates } from "../escrow/swapEscrowReader.js"

export type { WithdrawArgs }

export async function buildMultiStepRecoverCall(args: {
  executor: Address
  portal: Address
  chainId: bigint
  release: WithdrawArgs
  recoverySalt: Hex
  account: Address
  sign: (digest: Hex) => Promise<Hex>
  recipient: Address
  deadline: bigint
}): Promise<{ to: Address; data: Hex }> {
  const { executor, release, recipient, deadline } = args
  const digest = multiStepRecoveryDigest({
    executor,
    chainId: args.chainId,
    withdrawalId: release.withdrawalId,
    recipient,
    deadline,
  })
  const data = encodeMultiStepRecover({
    portal: args.portal,
    args: release,
    recoverySalt: args.recoverySalt,
    account: args.account,
    signature: await args.sign(digest),
    recipient,
    deadline,
  })
  return { to: executor, data }
}

export async function releaseSimulates(
  client: Pick<PublicClient, "call">,
  portal: Address,
  release: WithdrawArgs,
): Promise<boolean> {
  const data = encodeFunctionData({
    abi: OxidePortalAbi,
    functionName: "withdraw",
    args: [release],
  })
  return await callSimulates(client, { to: portal, data })
}

export interface MultiStepRecovery {
  txHash: Hash
  recipient: Address
  amount: bigint
  blockNumber: bigint
  logIndex: number
}

export async function readMultiStepRecoveries(
  client: Pick<PublicClient, "getContractEvents">,
  args: { executor: Address; withdrawalId: Hex; from: bigint; to: bigint },
): Promise<MultiStepRecovery[]> {
  const logs = await client.getContractEvents({
    address: args.executor,
    abi: MultiStepExecutorAbi,
    eventName: "Recovered",
    args: { withdrawalId: args.withdrawalId },
    fromBlock: args.from,
    toBlock: args.to,
  })
  return logs.flatMap((log) => {
    const { recipient, amount } = log.args
    if (recipient === undefined || amount === undefined) return []
    const { transactionHash: txHash, blockNumber, logIndex } = log
    return [{ txHash, recipient, amount, blockNumber, logIndex }]
  })
}
