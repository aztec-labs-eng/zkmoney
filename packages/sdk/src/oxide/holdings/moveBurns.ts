/**
 * The account's moves, read back from the recovery events of its burns: what a device with no
 * record of a move needs to find its deposit and claim it.
 */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import {
  ERC4626AdapterAbi,
  MakerPsmAdapterAbi,
  PortalDepositAdapterAbi,
  SkyConverterAdapterAbi,
  UniswapV3AdapterAbi,
} from "@oxide/l1-contracts/artifacts.js"
import { decodeMultiStepPayload } from "@oxide/l1-contracts/multi_step/index.js"
import { computeWithdrawalId } from "@oxide/oxide-lib/hash.js"
import { recoverWithdrawals } from "@oxide/oxide-client/withdrawal_recovery.js"
import type { RecoveredWithdrawal } from "@oxide/oxide-client/withdrawal_recovery.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import { decodeFunctionData, getAddress } from "viem"
import type { Address, Hex } from "viem"
import { OxideTokenContract } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { decodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import type { MoveStep } from "./moveRoute.js"

const ADAPTER_ABI = [
  ...ERC4626AdapterAbi,
  ...MakerPsmAdapterAbi,
  ...PortalDepositAdapterAbi,
  ...SkyConverterAdapterAbi,
  ...UniswapV3AdapterAbi,
]

/** The escrow a Sky escrow move's burn pays, and the DAI tip it pays whoever runs it. */
export interface MoveBurnEscrow {
  factory: Address
  address: Address
  tip: bigint
}

/** One move's burn, as its recovery events carry it. */
export interface MoveBurn {
  txHash: string
  /** When the burn's L2 block was made. */
  timestampMs: number
  /** The burn's withdrawal on L1, whose release the portal records as spent. */
  withdrawalId: Hex
  /** The withdrawal executor the burn pays: the `MultiStepExecutor`, or a Sky escrow move's. */
  executor: Address
  amount: bigint
  /** With the master secret, derives the deposit's claim secret. */
  nonce: Hex
  calls: MoveStep[]
  payloadBytes: number
  /** The portal the route deposits into, and what that deposit commits to. */
  destination: Address
  recipientCommitment: Hex
  /** Set on a Sky escrow move's burn. */
  escrow?: MoveBurnEscrow
}

/** What a burn's recovery events carry, before its tx is read. */
export type ReadBurn = Omit<MoveBurn, "txHash" | "timestampMs">

/**
 * The move a recovered burn made: a burn whose memo carries a move nonce and whose route ends in a
 * portal deposit. Undefined for any other burn.
 */
export function readMoveBurn(
  recovered: Pick<RecoveredWithdrawal, "finalizationData" | "memo">,
): Omit<ReadBurn, "withdrawalId"> | undefined {
  const nonce = decodeWithdrawalMemo(recovered.memo).vaultMove?.nonce
  if (!nonce) return undefined
  const { userPayload, executor, amount } = recovered.finalizationData
  let calls: (MoveStep & { args: readonly unknown[] })[]
  try {
    calls = decodeMultiStepPayload(userPayload).steps.map((step) => {
      const { functionName, args } = decodeFunctionData({ abi: ADAPTER_ABI, data: step.data })
      return { target: getAddress(step.target), call: functionName, args: args ?? [] }
    })
  } catch {
    return undefined
  }
  const deposit = calls.at(-1)
  if (deposit?.call !== "portalDeposit") return undefined
  const [portal, , recipientCommitment] = deposit.args as [Address, bigint, Hex]
  return {
    executor: getAddress(executor.toString()),
    amount,
    nonce,
    calls: calls.map(({ target, call }) => ({ target, call })),
    payloadBytes: userPayload.length,
    destination: getAddress(portal),
    recipientCommitment,
  }
}

export interface RecoverBurnsArgs {
  wallet: ObsidionWallet
  portal: PortalDomain
  owner: AztecAddress
}

/**
 * The account's burns of `portal`'s token that `read` reads as a move, with each burn's time and
 * withdrawal id. Reading the events syncs PXE first, so a fresh device sees every burn once its
 * sync reaches it.
 */
export async function recoverBurns(
  args: RecoverBurnsArgs,
  read: (
    recovered: Pick<RecoveredWithdrawal, "finalizationData" | "memo">,
  ) =>
    | Promise<Omit<ReadBurn, "withdrawalId"> | undefined>
    | Omit<ReadBurn, "withdrawalId">
    | undefined,
): Promise<MoveBurn[]> {
  const node = args.wallet.node
  const { withdrawals } = await recoverWithdrawals({
    wallet: args.wallet,
    chain: node,
    portal: args.portal,
    owner: args.owner,
    recoveryEventMetadata: OxideTokenContract.events.WithdrawalRecoveryChunk,
  })
  const burns: MoveBurn[] = []
  for (const withdrawal of withdrawals) {
    const move = await read(withdrawal)
    if (!move) continue
    const { blockNumber } = await node.getTxReceipt(withdrawal.txHash)
    if (blockNumber === undefined) continue
    const block = await node.getBlockData(BlockNumber(Number(blockNumber)))
    const timestamp = block?.header.globalVariables.timestamp
    if (timestamp === undefined) continue
    burns.push({
      ...move,
      txHash: withdrawal.txHash.toString(),
      timestampMs: Number(timestamp) * 1000,
      withdrawalId: computeWithdrawalId(
        withdrawal.txHash,
        withdrawal.messageHash,
      ).toString() as Hex,
    })
  }
  return burns
}

/** The account's executor move burns of `portal`'s token. */
export const recoverMoveBurns = (args: RecoverBurnsArgs): Promise<MoveBurn[]> =>
  recoverBurns(args, readMoveBurn)
