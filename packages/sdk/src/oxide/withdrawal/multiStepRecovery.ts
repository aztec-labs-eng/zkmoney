// The way back for a burn on the `MultiStepExecutor` whose route cannot run, such as a vault move or
// a bridge-out: a simulation of its release tells, and `MultiStepExecutor.recover` releases the
// withdrawal itself and pays all of it but the prover tip to the recipient the recovery account
// signs for.
import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import {
  encodeMultiStepRecover,
  multiStepRecoveryDigest,
} from "@obsidion/l1-contracts/multi_step/index.js"
import type { WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import {
  BaseError,
  ContractFunctionRevertedError,
  encodeFunctionData,
  ExecutionRevertedError,
  RawContractError,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
} from "viem"

export type { WithdrawArgs }

/**
 * Who can take back a burn whose route cannot run: `account` signs the recovery, and `salt` hides
 * it in the payload's recovery commitment.
 */
export interface BurnRecovery {
  account: Address
  salt: Fr
}

export async function buildMultiStepRecoverCall(args: {
  executor: Address
  /** The portal the burn withdraws from. */
  portal: Address
  chainId: bigint
  /** The burn's release arguments, as the portal's `withdraw` takes them. */
  release: WithdrawArgs
  recoverySalt: Hex
  account: Address
  /** Signs a digest as `account`. */
  sign: (digest: Hex) => Promise<Hex>
  recipient: Address
  /** Unix seconds. */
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

/**
 * Whether the burn's release runs its route now: a route past its floor, or a deposit Across
 * refuses, reverts it. A release that simulates can still revert once sent, if the price moves first.
 */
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

/** Whether `call` runs on L1 now: false when it reverts, a throw when the read itself fails. */
async function callSimulates(
  client: Pick<PublicClient, "call">,
  call: { to: Address; data: Hex; account?: Address },
): Promise<boolean> {
  try {
    await client.call(call)
    return true
  } catch (err) {
    if (
      err instanceof BaseError &&
      err.walk(
        (e) =>
          e instanceof ContractFunctionRevertedError ||
          e instanceof ExecutionRevertedError ||
          e instanceof RawContractError,
      )
    ) {
      return false
    }
    // A revert without decodable data still surfaces as an execution error carrying "reverted".
    if (err instanceof BaseError && /revert/i.test(err.shortMessage)) return false
    throw err
  }
}

/** A `Recovered` the executor logged: whom it names and what, where it sits on L1. */
export interface MultiStepRecovery {
  txHash: Hash
  recipient: Address
  amount: bigint
  blockNumber: bigint
  logIndex: number
}

/**
 * Every `Recovered` the executor logged for `withdrawalId` in L1 blocks `[from, to]`, in log order.
 * Anyone can call `recover` with a portal of their own and log one for any withdrawal, so a log
 * proves nothing alone: the recovery is the one `recover` logs right after the withdrawal's own
 * release, in its tx, when that release's call paid all of it on to the recipient and ran no route.
 */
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
