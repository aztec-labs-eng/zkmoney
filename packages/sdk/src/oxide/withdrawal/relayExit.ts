// A relayed exit takes two L2 txs. The first burns, and broadcasts nothing. The second requests the burn's release
// from the deployment's relay: a call of the `RelayWithdrawalAdapter` whose precondition message is the burn's own
// L2-to-L1 message. A relayer waits for the proof that puts the message in the Outbox, and the relay's executor
// appends the message's witness to the call.
//
// The second tx carries the TEE's finalization signature, so it needs the archive that the signature anchors. That is
// the archive of the checkpoint that holds the burn: the portal checks that the checkpoint is proven only when the call
// runs, so the request can go out as soon as the checkpoint is on L1.
//
// The signature is public once the second tx is. Anyone can then call the portal first: the burn's recipient is paid
// all the same, and the relay request reverts until its deadline.
//
// Narrow subpath imports only: the `@oxide/*` barrels re-export node-only modules that break browser bundles.
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { TxHash, TxStatus } from "@aztec-labs/stdlib/tx"

import { relayL1OperationOf, type RelayL1Operation } from "@obsidion/app-client/relay_calls.js"
import { encodeRelayWithdrawal } from "@obsidion/l1-contracts/relay_withdrawal.js"
import { StablecoinWithdrawalRoute } from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import {
  type ArchiveRef,
  checkpointContainsBlock,
  resolveArchive,
} from "@oxide/oxide-client/archive_ref.js"
import type { ChainDataSource } from "@oxide/oxide-client/chain_data_source.js"
import { EnclaveUnavailable } from "@oxide/oxide-client/errors.js"
import { portalInboxMessageLog } from "@oxide/oxide-client/l1_to_l2_history.js"
import {
  resolveWithdrawal,
  signWithdrawalFinalization,
} from "@oxide/oxide-client/utils/withdrawal.js"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { computeWithdrawMessageHash } from "@oxide/oxide-lib/hash.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import {
  toOutboxWithdrawal,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"

import type { Address, Hex } from "viem"

import type { RelayLatencyOffer, RelayOperationKind } from "../../services/relay/relayQuote.js"
import {
  sponsoredRelayInteractions,
  type SentRelayRequest,
  type SponsoredRelay,
} from "../../services/relay/sponsoredRelay.js"
import { computeWithdrawalId } from "./burnWithdrawals.js"
import { decodeWalletWithdrawalPayload } from "./plainWithdrawal.js"
import {
  burnWithdrawal,
  WithdrawFinalizationError,
  type WithdrawFinalizationDeps,
} from "./withdrawFinalizationCall.js"
import { isWithdrawalSpent } from "./withdrawalFinalization.js"

/** What the relay request that releases a relayed burn targets, known when the burn is planned. */
export interface PlannedRelayExit {
  /** The deployment's `RelayWithdrawalAdapter`, the target of the request. */
  adapter: Address
  /** The portal that releases the burn. */
  portal: Address
  /** The executor the burn pays. */
  executor: Address
}

/**
 * A relayed burn that is sent and whose release is not requested yet. It holds only strings, so a wallet keeps it
 * across a reload.
 */
export interface PendingRelayExit extends PlannedRelayExit {
  /** The hash of the L2 tx that burned. */
  burnTxHash: Hex
  /**
   * The burn's finalization data, as oxide-lib's `encodeFinalizationData` encodes it. Absent: the burn's owner
   * recovers it from the burn's recovery events.
   */
  finalizationRequest?: Hex
}

/** The burn's checkpoint is not on L1 yet, so no archive can anchor its release. Try again later. */
export class RelayExitNotCheckpointedError extends Error {
  constructor(readonly burnTxHash: string) {
    super(`Burn tx ${burnTxHash} is not in a checkpoint on L1 yet.`)
    this.name = "RelayExitNotCheckpointedError"
  }
}

/** The burn offers a relayer tip, which the relay's exit adapter can pay to nobody: no relay request releases it. */
export class RelayExitTippedError extends Error {
  constructor(readonly burnTxHash: string, readonly relayerTip: bigint) {
    super(
      `Burn tx ${burnTxHash} offers a relayer tip of ${relayerTip}, so the relay cannot release it.`,
    )
    this.name = "RelayExitTippedError"
  }
}

/**
 * Whether the release of a burn with this receipt status can be requested: its checkpoint is on L1, proven or not.
 * A status before that has no archive on L1 to anchor the release at.
 */
export function isBurnCheckpointed(status: TxStatus): boolean {
  return (
    status === TxStatus.CHECKPOINTED || status === TxStatus.PROVEN || status === TxStatus.FINALIZED
  )
}

/**
 * The precondition message of a relayed exit: the leaf that the Outbox holds for the withdrawal, which the portal
 * consumes. It is the hash of the L2-to-L1 message from the L2 token to the portal, the value that the burn's tx
 * effect lists and that a relayer asks its node a witness for.
 */
export function relayExitMessage(
  portal: PortalDomain,
  finalizationData: WithdrawalFinalizationData,
): Fr {
  return computeWithdrawMessageHash(portal, toOutboxWithdrawal(finalizationData))
}

/**
 * The archive that a relayed exit anchors at: the one after the last block of the checkpoint that holds the burn.
 * Throws {@link RelayExitNotCheckpointedError} until that checkpoint is on L1.
 */
export async function burnCheckpointArchive(
  chain: Pick<ChainDataSource, "getTxReceipt" | "getBlockData" | "getCheckpointsData">,
  txHash: TxHash,
): Promise<ArchiveRef> {
  const receipt = await chain.getTxReceipt(txHash)
  if (!isBurnCheckpointed(receipt.status) || receipt.blockNumber === undefined) {
    throw new RelayExitNotCheckpointedError(txHash.toString())
  }
  const block = await chain.getBlockData(receipt.blockNumber)
  if (!block) throw new RelayExitNotCheckpointedError(txHash.toString())
  const [checkpoint] = await chain.getCheckpointsData({ from: block.checkpointNumber, limit: 1 })
  if (
    !checkpoint ||
    checkpoint.checkpointNumber !== block.checkpointNumber ||
    !checkpointContainsBlock(checkpoint, receipt.blockNumber)
  ) {
    throw new RelayExitNotCheckpointedError(txHash.toString())
  }
  const archive = await resolveArchive(chain as ChainDataSource, checkpoint.archive.root)
  if (archive.checkpointNumber !== checkpoint.checkpointNumber) {
    throw new Error(
      `Archive ${archive.root} ends checkpoint ${archive.checkpointNumber}, not the burn's checkpoint ${checkpoint.checkpointNumber}.`,
    )
  }
  return archive
}

/** The user payloads of the plain and the stablecoin withdrawal executors, in bytes. */
const PLAIN_PAYLOAD_BYTES = 64
const STABLECOIN_PAYLOAD_BYTES = 101
/** The user payload bytes that the adapter's `withdraw4` and `withdraw32` hold. */
const WITHDRAW4_PAYLOAD_BYTES = 4 * 32
const WITHDRAW32_PAYLOAD_BYTES = 32 * 32

/**
 * The kind that sets the gas limit of a burn's relay request, by what its executor does with `userPayload`.
 * Throws {@link RelayExitTippedError} for a plain or stablecoin payload that offers a relayer tip.
 */
export function relayExitKind(burnTxHash: string, userPayload: Buffer): RelayOperationKind {
  if (userPayload.length > WITHDRAW32_PAYLOAD_BYTES) return "withdrawalLarge"
  if (userPayload.length > WITHDRAW4_PAYLOAD_BYTES) return "withdrawalMultiStep"
  if (
    userPayload.length !== PLAIN_PAYLOAD_BYTES &&
    userPayload.length !== STABLECOIN_PAYLOAD_BYTES
  ) {
    return "withdrawal"
  }
  const { relayerTip, stablecoin } = decodeWalletWithdrawalPayload(userPayload)
  if (relayerTip !== 0n) throw new RelayExitTippedError(burnTxHash, relayerTip)
  const swaps =
    stablecoin !== undefined &&
    (stablecoin.route !== StablecoinWithdrawalRoute.DAI || stablecoin.daiForGas > 0n)
  return swaps ? "withdrawalSwap" : "withdrawal"
}

/** The oxide-client steps of a relayed exit. Tests replace them, as they need a real tx effect and an enclave. */
const RELAY_EXIT_STEPS = { resolveWithdrawal, signWithdrawalFinalization, burnWithdrawal }

export interface RelayExitOptions {
  /** The account that burned, whose recovery events give the data of an exit without `finalizationRequest`. */
  owner?: AztecAddress
  /** Which of the owner's withdrawals in the burn. A wallet burn makes one. */
  withdrawalIndex?: number
  /** Pays the first prover of the request's checkpoint, so that the proof the release waits for lands sooner. */
  latency?: RelayLatencyOffer
  /** How long a relayer may run the request, in place of the default of its kind. */
  ttlSeconds?: bigint
}

export interface RelayExitRequest {
  /** The calls of the second tx: `subscribe` for a user without an allowance, then the relay request. */
  interactions: ContractFunctionInteraction[]
  /** The request as sent: its operation, quote and id. */
  requests: SentRelayRequest[]
  withdrawalId: Hex
}

/**
 * Build the tx that requests the release of the relayed burn `exit` through `relay`.
 *
 * It verifies the burn's finalization data against the burn's tx, anchors at the archive of the burn's checkpoint,
 * gets the TEE's finalization signature, and requests a call of the exit adapter with the withdrawal's message as its
 * precondition.
 *
 * Throws {@link RelayExitNotCheckpointedError} until the burn's checkpoint is on L1, {@link RelayExitTippedError} for
 * a burn that offers a relayer tip, and a {@link WithdrawFinalizationError} for a withdrawal that is already released
 * or an enclave that cannot be reached. The cheap reads run first: the enclave signature replays the blocks of the
 * burn's checkpoint.
 */
export async function buildRelayExitRequest(
  deps: WithdrawFinalizationDeps,
  exit: PendingRelayExit,
  relay: SponsoredRelay,
  options: RelayExitOptions = {},
  steps: typeof RELAY_EXIT_STEPS = RELAY_EXIT_STEPS,
): Promise<RelayExitRequest> {
  const { node, portal } = deps
  if (!portal.l1Portal.equals(EthAddress.fromString(exit.portal))) {
    throw new Error(
      `Burn tx ${exit.burnTxHash} is released by portal ${exit.portal}, not ${portal.l1Portal}.`,
    )
  }
  const txHash = TxHash.fromString(exit.burnTxHash)
  const source = exit.finalizationRequest
    ? { finalizationRequest: exit.finalizationRequest }
    : { owner: needOwner(options.owner), withdrawalIndex: options.withdrawalIndex }
  const withdrawal = await steps.burnWithdrawal(
    { ...deps, executor: exit.executor },
    { ...source, burnTxHash: exit.burnTxHash },
    txHash,
  )
  const { finalizationData } = withdrawal
  if (!finalizationData.executor.equals(EthAddress.fromString(exit.executor))) {
    throw new Error(
      `Burn tx ${exit.burnTxHash} does not withdraw through executor ${exit.executor}.`,
    )
  }
  const kind = relayExitKind(exit.burnTxHash, finalizationData.userPayload)

  const withdrawalId = computeWithdrawalId(txHash, withdrawal.messageHash).toString() as Hex
  if (await isWithdrawalSpent(deps.l1, exit.portal, withdrawalId)) {
    throw new WithdrawFinalizationError(
      "already-finalized",
      `Withdrawal ${withdrawalId} has already been released on L1.`,
    )
  }

  const archive = await burnCheckpointArchive(node, txHash)

  const ctx = {
    chain: node,
    signer: deps.signer,
    l2Token: portal.l2Token,
    portal: {
      address: portal.l1Portal,
      getRollupVersion: () => Promise.resolve(portal.rollupVersion),
      getChainId: () => portal.l1ChainId,
    },
    l1ToL2Messages: portalInboxMessageLog(new OxidePortalContract(deps.l1, portal.l1Portal)),
  }
  const resolved = await steps.resolveWithdrawal(ctx, { txHash, finalizationData })
  let finalization
  try {
    finalization = await steps.signWithdrawalFinalization(ctx, {
      txHash,
      anchorBlockHash: resolved.anchorBlockHash,
      withdrawalSignature: finalizationData.withdrawalSignature,
      archive,
      messageHash: resolved.messageHash,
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
  if (finalization.withdrawalId.toString().toLowerCase() !== withdrawalId.toLowerCase()) {
    throw new Error("Enclave finalization withdrawal ID does not match the burn's withdrawal.")
  }

  const content = toOutboxWithdrawal(finalizationData)
  const call = encodeRelayWithdrawal({
    adapter: exit.adapter,
    portal: exit.portal,
    content: {
      executor: content.executor.toString() as Address,
      userPayloadHash: content.userPayloadHash.toString() as Hex,
      amount: content.amount,
      proverTip: content.proverTip,
      randomness: content.randomness.toBigInt(),
    },
    userPayload: `0x${finalizationData.userPayload.toString("hex")}`,
    checkpointNumber: BigInt(archive.checkpointNumber),
    withdrawalId,
    teeSignature: finalization.signature.toString() as Hex,
  })
  const operation = relayExitOperation(call, resolved.messageHash, txHash)
  const { interactions, requests } = await sponsoredRelayInteractions(relay, [
    {
      operation,
      kind,
      quoteOptions: {
        ...(options.ttlSeconds !== undefined ? { ttlSeconds: options.ttlSeconds } : {}),
        ...(options.latency ? { latency: options.latency } : {}),
      },
    },
  ])
  return { interactions, requests, withdrawalId }
}

/**
 * The relay operation of an exit adapter call: its precondition is the withdrawal's message, which the burn's tx
 * sent, not the tx of the request.
 */
export function relayExitOperation(
  call: Parameters<typeof relayL1OperationOf>[0],
  message: Fr,
  burnTxHash: TxHash,
): RelayL1Operation {
  return relayL1OperationOf(call, { message, txHash: burnTxHash })
}

function needOwner(owner: AztecAddress | undefined): AztecAddress {
  if (!owner) {
    throw new Error(
      "A relayed exit without its finalization request needs the account that burned.",
    )
  }
  return owner
}
