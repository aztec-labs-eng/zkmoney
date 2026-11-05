/**
 * The account's vault moves, read back from the recovery events of its burns: what a device with no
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
import { recoverWithdrawals } from "@oxide/oxide-client/withdrawal_recovery.js"
import type { RecoveredWithdrawal } from "@oxide/oxide-client/withdrawal_recovery.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import { decodeFunctionData, getAddress } from "viem"
import type { Address, Hex } from "viem"
import { OxideTokenContract } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { decodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import type { VaultMoveStep } from "./vaultRoute.js"

const ADAPTER_ABI = [
  ...ERC4626AdapterAbi,
  ...MakerPsmAdapterAbi,
  ...PortalDepositAdapterAbi,
  ...SkyConverterAdapterAbi,
  ...UniswapV3AdapterAbi,
]

/** One vault move's burn, as its recovery events carry it. */
export interface VaultMoveBurn {
  txHash: string
  /** When the burn's L2 block was made. */
  timestampMs: number
  /** The `MultiStepExecutor` the burn pays. */
  executor: Address
  amount: bigint
  /** With the master secret, derives the deposit's claim secret. */
  nonce: Hex
  calls: VaultMoveStep[]
  payloadBytes: number
  /** The vault the route enters or leaves. */
  vault: Address
  /** The portal the route deposits into, and what that deposit commits to. */
  destination: Address
  recipientCommitment: Hex
}

/** The move a recovered burn made; undefined for any other burn, or a route no vault move builds. */
export function readVaultMoveBurn(
  recovered: Pick<RecoveredWithdrawal, "finalizationData" | "memo">,
): Omit<VaultMoveBurn, "txHash" | "timestampMs"> | undefined {
  const nonce = decodeWithdrawalMemo(recovered.memo).vaultMove?.nonce
  if (!nonce) return undefined
  const { userPayload, executor, amount } = recovered.finalizationData
  let calls: (VaultMoveStep & { args: readonly unknown[] })[]
  try {
    calls = decodeMultiStepPayload(userPayload).steps.map((step) => {
      const { functionName, args } = decodeFunctionData({ abi: ADAPTER_ABI, data: step.data })
      return { target: getAddress(step.target), call: functionName, args: args ?? [] }
    })
  } catch {
    return undefined
  }
  const vaultStep = calls.find((c) => c.call === "erc4626Deposit" || c.call === "erc4626Redeem")
  const deposit = calls.at(-1)
  if (!vaultStep || deposit?.call !== "portalDeposit") return undefined
  const [portal, , recipientCommitment] = deposit.args as [Address, bigint, Hex]
  return {
    executor: getAddress(executor.toString()),
    amount,
    nonce,
    calls: calls.map(({ target, call }) => ({ target, call })),
    payloadBytes: userPayload.length,
    vault: getAddress(vaultStep.args[0] as Address),
    destination: getAddress(portal),
    recipientCommitment,
  }
}

/**
 * The account's vault-move burns of `portal`'s token. Reading the events syncs PXE first, so a fresh
 * device sees every burn once its sync reaches it.
 */
export async function recoverVaultMoveBurns(args: {
  wallet: ObsidionWallet
  portal: PortalDomain
  owner: AztecAddress
}): Promise<VaultMoveBurn[]> {
  const node = args.wallet.node
  const { withdrawals } = await recoverWithdrawals({
    wallet: args.wallet,
    chain: node,
    portal: args.portal,
    owner: args.owner,
    recoveryEventMetadata: OxideTokenContract.events.WithdrawalRecoveryChunk,
  })
  const burns: VaultMoveBurn[] = []
  for (const withdrawal of withdrawals) {
    const move = readVaultMoveBurn(withdrawal)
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
    })
  }
  return burns
}
