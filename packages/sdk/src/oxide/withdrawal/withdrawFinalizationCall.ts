// The self-finalize exit for an L2->L1 withdrawal the relayer has not released: given the burn tx
// hash and its finalization data, assemble the `OxidePortal.withdraw` call anyone may submit. The
// data is the burn's finalization request, as the wallet kept it at submit, or the owner recovers it
// from the burn's recovery events. The portal pays the executor
// the burn named, which takes its fee, pays the burn's relayer tip to `tipRecipient` and the rest to
// the recipient the burn named.
//
// A relayer that wins the race makes this call revert (`OxidePortal__WithdrawalAlreadyClaimed`);
// the already-finalized read below is the cheap refusal before the enclave signs.
//
// This module stops at the calldata; who signs and broadcasts it is the caller's business.
//
// Narrow subpath imports only — the `@oxide/*` barrels re-export node-only modules that break
// browser bundles.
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

import {
  computeWithdrawalId,
  fetchWithdrawalIds,
  recoverBurnWithdrawals,
} from "./burnWithdrawals.js"
import { isWithdrawalSpent } from "./withdrawalFinalization.js"

/**
 * The failures a caller can say something honest about. Everything else — an unreachable node, a
 * malformed burn, an enclave that answered and refused — propagates raw.
 */
export type WithdrawFinalizationFailure =
  /** `$isWithdrawalSpent` is already true: someone else released this withdrawal. */
  | "already-finalized"
  /** No outbox membership witness yet — the burn's epoch is not proven on L1. */
  | "not-yet-finalizable"
  /** The request never reached a working enclave. */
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
  /** The owner's wallet, which reads the burn's recovery events. Unused with a finalization request. */
  wallet?: Pick<Wallet, "getPrivateEvents">
  /** Enclave RPC. Unauthenticated — it checks the request against chain data, not against a caller. */
  signer: RegisteredTeeSigner
  portal: PortalDomain
  /** The executor the burn's record names; a burn through any other executor is refused. */
  executor: Hex
  /** L1 client for the already-finalized pre-flight, the portal's freeze state and the Inbox's messages. */
  l1: PublicClient
}

/** Where a burn's finalization data comes from. */
export type BurnFinalizationSource =
  | {
      /** The account the burn spent from, whose recovery events hold it. */
      owner: AztecAddress
      /** Which of the owner's withdrawals in the burn. Left out only for a burn that makes one. */
      withdrawalId?: Hex
    }
  | {
      /** The burn's finalization request, as oxide-lib's `encodeFinalizationData` encodes it. */
      finalizationRequest: Hex
    }

export type WithdrawFinalizationArgs = BurnFinalizationSource & {
  /** L2 burn tx hash. Everything else re-derives from it and the finalization data. */
  burnTxHash: Hex
  /** Who the executor pays the burn's relayer tip and the subsidy to. */
  tipRecipient: Hex
}

export interface WithdrawFinalizationCall {
  /** The portal. */
  to: Address
  data: Hex
  withdrawalId: Hex
}

/**
 * Build the finalization call for `burnTxHash`.
 *
 * Ordered cheapest-first: the recovery read and the already-finalized read cost a few round trips, the
 * outbox witness one more, and only then does the enclave signature run — it replays the burn
 * checkpoint's blocks with bodies, which is a large fetch and must never be speculative.
 */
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

  // Built server-side from the node's own Outbox; absent until a proven root covers the burn's
  // checkpoint, which is exactly the "not finalizable yet" signal.
  if (!(await node.getL2ToL1MembershipWitness(txHash, withdrawal.messageHash))) {
    throw new WithdrawFinalizationError(
      "not-yet-finalizable",
      `Burn tx ${args.burnTxHash} has no L2->L1 membership witness yet — its epoch is not proven.`,
    )
  }

  const relayerPayload = encodeExecutorRelayerPayload({
    tipRecipient: EthAddress.fromString(args.tipRecipient),
  })

  // A node keeps the world state of recent checkpoints only, so the finalization anchors at the
  // latest proven checkpoint, and rebuilds the burn block's L1->L2 witness from the Inbox's messages.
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

/** The burn's withdrawal, verified against the tx that made it. */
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
  const withdrawals = await recoverBurnWithdrawals({
    wallet: deps.wallet,
    node,
    portal,
    owner: source.owner,
    txHash,
  })
  const id = source.withdrawalId?.toLowerCase() ?? (await onlyWithdrawalId(node, portal, txHash))
  const withdrawal = withdrawals.find(
    ({ messageHash }) => computeWithdrawalId(txHash, messageHash).toString() === id,
  )
  if (!withdrawal) {
    throw new Error(
      `Burn tx ${source.burnTxHash} recovered ${withdrawals.length} withdrawals; none is ${id}.`,
    )
  }
  return withdrawal
}

/**
 * The ID of the one withdrawal a burn attests. What its owner recovers does not prove it made no
 * other: another's withdrawal, or one whose event is not synced yet, is missing there.
 */
async function onlyWithdrawalId(
  node: AztecNode,
  portal: PortalDomain,
  txHash: TxHash,
): Promise<string> {
  const attested = await fetchWithdrawalIds(node, txHash, portal.l2Token)
  const [only] = attested
  if (!only || attested.length > 1) {
    throw new Error(`Burn tx ${txHash} makes ${attested.length} withdrawals; name one by its ID.`)
  }
  return only.withdrawalId.toString()
}

/**
 * The burn's release arguments, as its finalization call carries them: what the portal's
 * `withdraw` and a `MultiStepExecutor.recover` take. Refuses as `buildWithdrawFinalizationCall`.
 */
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
