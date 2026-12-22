import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { TxHash } from "@aztec-labs/stdlib/tx"

import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { OxidePortalContract, type WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
import { resolveWithdrawalArchive } from "@oxide/oxide-client/archive_ref.js"
import { buildWithdrawalFinalizationCalldata } from "@oxide/oxide-client/atlatl/withdrawal_finalization.js"
import { EnclaveUnavailable } from "@oxide/oxide-client/errors.js"
import { portalInboxMessageLog } from "@oxide/oxide-client/l1_to_l2_history.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import {
  verifyWithdrawalInTx,
  type VerifiedWithdrawalInTx,
} from "@oxide/oxide-client/withdrawal_in_tx.js"
import { encodeExecutorRelayerPayload } from "@obsidion/l1-contracts/executor.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import { decodeFinalizationData } from "@oxide/oxide-lib/withdrawal_finalization_data.js"

import { decodeFunctionData, type Address, type Hex, type PublicClient } from "viem"

import { computeWithdrawalId, recoverBurnWithdrawals } from "./burnWithdrawals.js"
import { isWithdrawalSpent } from "./withdrawalFinalization.js"

export type WithdrawFinalizationFailure =
  | "already-finalized"
  | "not-yet-finalizable"
  | "enclave-unavailable"

export class WithdrawFinalizationError extends Error {
  constructor(
    readonly reason: WithdrawFinalizationFailure,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = "WithdrawFinalizationError"
  }
}

export interface WithdrawFinalizationDeps {
  node: AztecNode
  wallet?: Pick<Wallet, "getPrivateEvents">
  signer: RegisteredTeeSigner
  portal: PortalDomain
  executor: Hex
  l1: PublicClient
}

export type BurnFinalizationSource =
  | {
      owner: AztecAddress
      withdrawalIndex?: number
    }
  | {
      finalizationRequest: Hex
    }

export type WithdrawFinalizationArgs = BurnFinalizationSource & {
  burnTxHash: Hex
  tipRecipient: Hex
}

export interface WithdrawFinalizationCall {
  to: Address
  data: Hex
  withdrawalId: Hex
}

export async function buildWithdrawFinalizationCall(
  deps: WithdrawFinalizationDeps,
  args: WithdrawFinalizationArgs,
): Promise<WithdrawFinalizationCall> {
  const { node, portal } = deps
  const txHash = TxHash.fromString(args.burnTxHash)
  const withdrawal = await burnWithdrawal(deps, args, txHash)
  if (!withdrawal.finalizationData.executor.equals(EthAddress.fromString(deps.executor))) {
    throw new Error(
      `Burn tx ${args.burnTxHash} does not withdraw through executor ${deps.executor}.`,
    )
  }

  const withdrawalId = computeWithdrawalId(txHash, withdrawal.messageHash).toString() as Hex
  const l1Portal = portal.l1Portal.toString() as Address
  if (await isWithdrawalSpent(deps.l1, l1Portal, withdrawalId)) {
    throw new WithdrawFinalizationError(
      "already-finalized",
      `Withdrawal ${withdrawalId} has already been released on L1.`,
    )
  }

  if (!(await node.getL2ToL1MembershipWitness(txHash, withdrawal.messageHash))) {
    throw new WithdrawFinalizationError(
      "not-yet-finalizable",
      `Burn tx ${args.burnTxHash} has no L2->L1 membership witness yet — its epoch is not proven.`,
    )
  }

  const relayerPayload = encodeExecutorRelayerPayload({
    tipRecipient: EthAddress.fromString(args.tipRecipient),
  })

  const l1PortalContract = new OxidePortalContract(deps.l1, portal.l1Portal)
  let data: Hex
  try {
    data = await buildWithdrawalFinalizationCalldata(
      {
        chain: node,
        signer: deps.signer,
        l2Token: portal.l2Token,
        portal: {
          address: portal.l1Portal,
          getRollupVersion: () => Promise.resolve(portal.rollupVersion),
          getChainId: () => portal.l1ChainId,
        },
        l1ToL2Messages: portalInboxMessageLog(l1PortalContract),
      },
      {
        withdrawal,
        archiveRoot: await resolveWithdrawalArchive(l1PortalContract, node, txHash),
        relayerPayload,
      },
    )
  } catch (err) {
    if (err instanceof EnclaveUnavailable) {
      throw new WithdrawFinalizationError(
        "enclave-unavailable",
        "The signing enclave could not be reached.",
        { cause: err },
      )
    }
    throw err
  }

  const signed = decodeFunctionData({ abi: OxidePortalAbi, data })
  if (
    signed.functionName !== "withdraw" ||
    signed.args[0].withdrawalId.toLowerCase() !== withdrawalId.toLowerCase()
  ) {
    throw new Error("Enclave finalization withdrawal ID does not match the burn's withdrawal.")
  }
  return { to: l1Portal, data, withdrawalId }
}

async function burnWithdrawal(
  deps: WithdrawFinalizationDeps,
  source: BurnFinalizationSource & { burnTxHash: Hex },
  txHash: TxHash,
): Promise<VerifiedWithdrawalInTx> {
  const { node, portal } = deps
  if ("finalizationRequest" in source) {
    const finalizationData = decodeFinalizationData(
      Buffer.from(source.finalizationRequest.slice(2), "hex"),
    )
    const withdrawal = { txHash, finalizationData }
    return { ...withdrawal, ...(await verifyWithdrawalInTx(node, portal, withdrawal)) }
  }
  if (!deps.wallet) throw new Error("Reading a burn's recovery events needs its owner's wallet.")
  const index = source.withdrawalIndex ?? 0
  const withdrawals = await recoverBurnWithdrawals({
    wallet: deps.wallet,
    node,
    portal,
    owner: source.owner,
    txHash,
  })
  const withdrawal = withdrawals[index]
  if (!withdrawal) {
    throw new Error(
      `Burn tx ${source.burnTxHash} recovered ${withdrawals.length} withdrawals; no index ${index}.`,
    )
  }
  return withdrawal
}

export async function buildBurnReleaseArgs(
  deps: WithdrawFinalizationDeps,
  args: WithdrawFinalizationArgs,
): Promise<WithdrawArgs> {
  const call = decodeFunctionData({
    abi: OxidePortalAbi,
    data: (await buildWithdrawFinalizationCall(deps, args)).data,
  })
  if (call.functionName !== "withdraw") throw new Error("the finalization call is not a withdraw")
  return call.args[0]
}
