// The self-finalize exit for an L2->L1 withdrawal the relayer has not released: given only the
// burn tx hash, assemble the `Pool.processWithdrawals` calldata anyone may submit.
//
// The Pool is the route every settled burn takes. `OxidePortal.processWithdrawal` accepts only
// `msg.sender == POOL`, and the portal's direct `withdraw` entrypoint admits a non-Pool caller
// only at `processorTip == 0` (`_enforceDirectCallRule`) — so a burn carrying the flat processor
// tip has no direct path at all. Routing through the Pool serves both: it is `external` with no
// caller check, and the tip it pays out goes to `msg.sender`, i.e. back to the wallet that
// self-finalizes.
//
// The batch carries the single entry, built exactly as the relayer builds each of its own
// (`atlatl-js`'s `toWithdrawalRequest` over `buildProcessWithdrawalRequest`): the `withdraw`
// calldata as `processData`, plus the `RewardContext` the Pool cross-checks field-for-field
// against what the portal returns (`_assertContextsMatch`).
//
// A relayer that wins the race does NOT revert this call: the Pool try/catches each entry, so a
// lost race skips it and the transaction succeeds having moved nothing.
//
// This module stops at the calldata; who signs and broadcasts it is the caller's business.
//
// Narrow subpath imports only — the `@oxide/*` barrels re-export node-only modules that break the
// Metro bundle.
import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { AztecNode } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"

import { OxidePortalAbi, PoolAbi } from "@oxide/l1-contracts"
import { resolveArchive, resolveBurnCheckpointArchive } from "@oxide/oxide-client/archive_ref.js"
import { EnclaveUnavailable } from "@oxide/oxide-client/errors.js"
import { produceArchivedTxEffectsHints } from "@oxide/oxide-client/produce_tx_effects_hints.js"
import { fetchSignerApprovalWitness } from "@oxide/oxide-client/signer_approval.js"
import { extractMetadata } from "@oxide/oxide-lib/da_extractors.js"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"

import {
  encodeAbiParameters,
  encodeFunctionData,
  getAbiItem,
  toFunctionSelector,
  type Abi,
  type AbiFunction,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"

import { fetchWithdrawalsWithIds, type WithdrawalPortalContext } from "./publishedWithdrawal.js"
import { isWithdrawalSpent } from "./withdrawalFinalization.js"

/** The operation the Pool's reward context is keyed by. */
const WITHDRAW_SELECTOR = toFunctionSelector(
  getAbiItem({ abi: OxidePortalAbi as Abi, name: "withdraw" }) as AbiFunction,
)

/** `IOxidePortal.OxidePortalWithdrawPolicyData`, which the portal ABI-encodes into its context. */
const WITHDRAW_POLICY_DATA_ABI = [
  {
    type: "tuple",
    components: [
      { name: "recipient", type: "address" },
      { name: "recipientAmount", type: "uint256" },
    ],
  },
] as const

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
  /** Enclave RPC. Unauthenticated — it checks the request against chain data, not against a caller. */
  signer: TeeSigner
  portalContext: WithdrawalPortalContext
  /** The Atlatl Pool the portal's `processWithdrawal` is gated on. */
  pool: Hex
  /**
   * The WITHDRAWAL subsidy manager paired with the pool — NOT the deposit-flow one. The Pool
   * rejects the zero address, but an unfunded manager is fine: it quotes
   * `min(balanceOf(this), …)`, so it quotes zero and nothing is released from it.
   */
  withdrawalSubsidyManager: Hex
  /** L1 client for the already-finalized pre-flight. */
  l1: PublicClient
}

export interface WithdrawFinalizationArgs {
  /** L2 burn tx hash. Everything else re-derives from it. */
  burnTxHash: Hex
  /** Which published withdrawal of the burn. A wallet burn publishes one. */
  withdrawalIndex?: number
}

export interface WithdrawFinalizationCall {
  /** The Atlatl Pool. */
  to: Address
  data: Hex
  withdrawalId: Hex
}

/**
 * Build the finalization call for `burnTxHash`.
 *
 * Ordered cheapest-first: the burn log and the already-finalized read cost two round trips, the
 * outbox witness one more, and only then does the enclave signature run — it replays the burn
 * checkpoint's blocks with bodies, which is a large fetch and must never be speculative.
 */
export async function buildWithdrawFinalizationCall(
  deps: WithdrawFinalizationDeps,
  args: WithdrawFinalizationArgs,
): Promise<WithdrawFinalizationCall> {
  const { node, portalContext } = deps
  const txHash = TxHash.fromString(args.burnTxHash)
  const index = args.withdrawalIndex ?? 0

  const { withdrawals, anchorBlockHash } = await fetchWithdrawalsWithIds(
    node,
    txHash,
    portalContext,
  )
  const withdrawal = withdrawals[index]
  if (!withdrawal) {
    throw new Error(
      `Burn tx ${args.burnTxHash} published ${withdrawals.length} withdrawals; no index ${index}.`,
    )
  }

  if (
    await isWithdrawalSpent(deps.l1, portalContext.l1Portal, withdrawal.withdrawalId.toString())
  ) {
    throw new WithdrawFinalizationError(
      "already-finalized",
      `Withdrawal ${withdrawal.withdrawalId} has already been released on L1.`,
    )
  }

  // Built server-side from the node's own Outbox; absent until a proven root covers the burn's
  // checkpoint, which is exactly the "not finalizable yet" signal.
  const witness = await node.getL2ToL1MembershipWitness(txHash, withdrawal.messageHash)
  if (!witness) {
    throw new WithdrawFinalizationError(
      "not-yet-finalizable",
      `Burn tx ${args.burnTxHash} has no L2->L1 membership witness yet — its epoch is not proven.`,
    )
  }

  const archive = await resolveArchive(node, await resolveBurnCheckpointArchive(node, txHash))
  const l2Token = AztecAddress.fromStringUnsafe(portalContext.l2Portal)

  const anchorBlockHashMembershipWitness = await node.getBlockHashMembershipWitness(
    archive.witnessReferenceBlockNumber,
    anchorBlockHash,
  )
  if (!anchorBlockHashMembershipWitness) {
    throw new Error(`Operation anchor block ${anchorBlockHash} is not in archive ${archive.root}`)
  }

  const hints = await produceArchivedTxEffectsHints(node, txHash, archive)
  const burnEffect = await node.getTxEffect(txHash)
  if (!burnEffect) {
    throw new Error(`Burn tx effect not found for hash ${args.burnTxHash}`)
  }
  const creationMetadata = await extractMetadata(burnEffect.data, l2Token)
  const signerApprovalWitness = await fetchSignerApprovalWitness(
    node,
    l2Token,
    creationMetadata.publicKey(),
    await hints.txEffectsHints.txBlockHeader.hash(),
  )

  const content = {
    l1Recipient: withdrawal.l1Recipient,
    amount: withdrawal.amount,
    processorTip: withdrawal.processorTip,
    proverTip: withdrawal.proverTip,
    randomness: withdrawal.randomness,
  }

  let finalization
  try {
    finalization = await deps.signer.signWithdrawalFinalization({
      archiveRoot: archive.root,
      hints,
      signature: withdrawal.signature,
      withdrawal: content,
      anchorBlockHashMembershipWitness,
      signerApprovalWitness,
    })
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

  // The message hash L1 rebuilds from the withdraw params. A mismatch means the enclave signed
  // something the portal will not accept, so the call would revert.
  if (!finalization.messageHash.equals(withdrawal.messageHash)) {
    throw new Error("Enclave finalization message hash does not match the published withdrawal.")
  }

  const withdrawalId = finalization.withdrawalId.toString() as Hex
  const path = witness.siblingPath.toFields().map((field) => field.toString())
  const processData = encodeFunctionData({
    abi: OxidePortalAbi,
    functionName: "withdraw",
    args: [
      {
        content: {
          recipient: content.l1Recipient.toString(),
          amount: content.amount,
          processorTip: content.processorTip,
          proverTip: content.proverTip,
          randomness: content.randomness.toBigInt(),
        },
        epochNumber: BigInt(witness.epochNumber),
        // Partial-proof depth of the root the witness was built against; the Outbox reads the
        // matching root slot from it.
        numCheckpointsInEpoch: BigInt(witness.numCheckpointsInEpoch),
        leafIndex: witness.leafIndex,
        path,
        checkpointNumber: BigInt(archive.checkpointNumber),
        withdrawalId,
        teeSignature: finalization.signature.toString(),
      },
    ],
  })

  // Every field is what `OxidePortal.processWithdrawal` will report back for this entry; the Pool
  // requires them equal. `recipientAmount` is the amount net of both tips.
  const subsidyContext = {
    operationSelector: WITHDRAW_SELECTOR,
    epochNumber: BigInt(witness.epochNumber),
    messageLeafIndex: witness.leafIndex,
    pathLength: BigInt(path.length),
    tip: content.processorTip,
    policyData: encodeAbiParameters(WITHDRAW_POLICY_DATA_ABI, [
      {
        recipient: content.l1Recipient.toString(),
        recipientAmount: content.amount - content.processorTip - content.proverTip,
      },
    ]),
  }

  const data = encodeFunctionData({
    abi: PoolAbi,
    functionName: "processWithdrawals",
    args: [
      portalContext.l1Portal,
      deps.withdrawalSubsidyManager,
      [{ processData, subsidyContext }],
    ],
  })

  return { to: deps.pool as Address, data, withdrawalId }
}
