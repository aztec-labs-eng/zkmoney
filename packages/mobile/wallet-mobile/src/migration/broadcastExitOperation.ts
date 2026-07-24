/**
 * Broadcast a batch of v4 exit payloads as one v5 L2 transaction.
 *
 * The payloads are built with the frozen v4 fork bound; this runs after the canonical toolchain is
 * restored, because the broadcast is an ordinary v5 transaction proved on the v5 stack. The two
 * windows are what make the exit work in one binary — see `generationToolchain`'s lease.
 */

import { AztecAddress } from "@aztec/aztec.js/addresses"
import { EthAddress } from "@aztec/foundation/eth-address"
import { encodePacked, keccak256, type Hex } from "viem"
import { BatchCall, NO_WAIT } from "@aztec/aztec.js/contracts"
import { encodeL1OperationCalldata } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { ContractService, DEFAULT_CONTRACTS, SIPABroadcasterContract } from "@obsidion/sdk"

import type { MobileV4ExitPayload } from "./v4StackDeps"
import { getGenerationSipaBroadcasterArtifact } from "@obsidion/front-core"
import {
  isCanonicalToolchainActive,
  withCanonicalToolchainLease,
} from "../platform/generationToolchain"
import { logger } from "@/utils/logger"

/** A single exit request measures ~9,572 B; anything larger is a payload-shape change. */
const EXPECTED_TIER_METHOD = "broadcast_l1_operation_16k"

/**
 * Broadcast calls per v5 transaction: the account entrypoint's 5-slot AppPayload minus the
 * sponsor-FPC fee call the wallet merges into slot 0. The test-account fee path uses no app call
 * (5 slots free), but sizing to 4 covers both.
 */
export const MAX_EXIT_CALLS_PER_TX = 4

export interface BroadcastExitOperationDeps {
  /** The user's canonical v5 wallet — the broadcast is sent from their own account. */
  wallet: {
    registerContract(instance: unknown, artifact: unknown): Promise<void>
    /** Resolves the sponsor-zk fee path; raises FeeUnavailableError when none applies. */
    getDefaultSendOptions(from: AztecAddress): Promise<Record<string, unknown>>
  }
  node: {
    getContract(address: AztecAddress): Promise<unknown>
    getTxReceipt(txHash: unknown): Promise<{ blockNumber?: number | bigint } | undefined>
  }
  /** The account the broadcast is sent from. */
  sender: AztecAddress
  /** `l2SipaBroadcaster` from the canonical oxide manifest tuple. */
  broadcasterAddress: string
}

const INCLUSION_POLL_MS = 1_000
const INCLUSION_TIMEOUT_MS = 180_000

/** Poll until the node reports the broadcast mined, and return the block it landed in. */
async function waitForInclusionBlock(
  node: BroadcastExitOperationDeps["node"],
  txHash: string,
): Promise<number> {
  const deadline = Date.now() + INCLUSION_TIMEOUT_MS
  while (Date.now() < deadline) {
    const receipt = await node.getTxReceipt(txHash as never).catch(() => undefined)
    if (receipt?.blockNumber != null) return Number(receipt.blockNumber)
    await new Promise((r) => setTimeout(r, INCLUSION_POLL_MS))
  }
  throw new Error(
    `v4 exit: broadcast ${txHash} was not mined within ${INCLUSION_TIMEOUT_MS}ms — it may still be ` +
      `live, so a retry reconciles rather than assuming it is gone`,
  )
}

export interface BroadcastedOperation {
  unitKey: string
  batch: number
  /** Content hash of (target, payoutToken, calldata) — the stable handle, not the L2 tx hash. */
  operationId: string
  /** L2 block the broadcast was included in; finality is read against this. */
  broadcastAtL2Block: number
  nullifiers: string[]
}

/**
 * The operation's identity as the executor computes it. Derived from content rather than the L2
 * tx hash so a rebroadcast of the same bytes is recognisable, and so the record's handle survives
 * a tx that never lands.
 */
export function computeOperationId(payload: {
  target: string
  payoutToken: string
  calldata: string
}): string {
  return keccak256(
    encodePacked(
      ["address", "address", "bytes"],
      [payload.target as Hex, payload.payoutToken as Hex, payload.calldata as Hex],
    ),
  )
}

/**
 * The fee payer must be in the PXE before `entrypoint_setup` simulates. Boot's initFPC
 * registration is best-effort (failures are warns), so re-assert here — idempotent when
 * already registered. Sponsor FPC is optional fallback fee infra; its failure never blocks.
 */
async function ensureFeeContractsRegistered(): Promise<void> {
  const contractService = ContractService.getInstance()
  await contractService.registerContractWithName(DEFAULT_CONTRACTS.obsidionFPC)
  await contractService
    .registerContractWithName(DEFAULT_CONTRACTS.sponsorFPC)
    .catch((err) => logger.warn("v4 exit: sponsor FPC registration failed (continuing):", err))
}

/** Register the broadcaster in the PXE. `at()` is a pure wrapper — it registers nothing. */
async function registerBroadcaster(
  deps: BroadcastExitOperationDeps,
  address: AztecAddress,
): Promise<SIPABroadcasterContract> {
  const instance = await deps.node.getContract(address)
  if (!instance) {
    throw new Error(`v4 exit: SIPABroadcaster not found on the canonical node at ${address.toString()}`)
  }
  const artifact = getGenerationSipaBroadcasterArtifact()
  await deps.wallet.registerContract(instance, artifact)
  return SIPABroadcasterContract.at(address, artifact as never, deps.wallet as never)
}

export async function broadcastExitOperations(
  deps: BroadcastExitOperationDeps,
  payloads: MobileV4ExitPayload[],
): Promise<BroadcastedOperation[]> {
  if (payloads.length === 0) {
    throw new Error("v4 exit: broadcast called with no payloads")
  }
  if (payloads.length > MAX_EXIT_CALLS_PER_TX) {
    throw new Error(
      `v4 exit: ${payloads.length} payloads exceed the ${MAX_EXIT_CALLS_PER_TX}-call budget of one ` +
        `entrypoint transaction (5 slots minus the fee call)`,
    )
  }
  // The artifact loader is no protection here: it selects on the static canonical manifest value
  // and memoizes, so it hands back the v5 artifact whichever fork is bound. Assert the binding.
  if (!isCanonicalToolchainActive()) {
    throw new Error(
      "v4 exit: refusing to broadcast while the frozen toolchain is bound — the broadcast is a v5 " +
        "transaction and would be proved on the v4 fork",
    )
  }

  const encoded = payloads.map((payload) => {
    const calldata = Buffer.from(payload.calldata.replace(/^0x/, ""), "hex")
    const { tier, bytesLen, fields } = encodeL1OperationCalldata(calldata)
    if (tier.method !== EXPECTED_TIER_METHOD) {
      // A larger tier means more field arguments on a private call — a materially bigger circuit to
      // prove on device. Fail loudly rather than silently paying for it.
      throw new Error(
        `v4 exit: payload for ${payload.unitKey} is ${calldata.length} bytes and selected ` +
          `${tier.method}; the exit is sized for ${EXPECTED_TIER_METHOD} and its cost model assumes it`,
      )
    }
    return { payload, tier, bytesLen, fields }
  })

  return withCanonicalToolchainLease(async () => {
    await ensureFeeContractsRegistered()
    const broadcaster = await registerBroadcaster(
      deps,
      AztecAddress.fromStringUnsafe(deps.broadcasterAddress),
    )
    // The encoder owns the tier→method mapping; dispatching on `tier.method` is the same call
    // oxide-client's `broadcastL1Operation` makes. Inlined because that module ships only as
    // TypeScript source in the vendored workspace — importing it would mean building the vendored
    // yarn tree in-tree, which mixes module realms and breaks cross-package instanceof.
    const interactions = encoded.map(({ payload, tier, bytesLen, fields }) =>
      (broadcaster.methods as Record<string, (...a: unknown[]) => unknown>)[tier.method](
        EthAddress.fromString(payload.target),
        EthAddress.fromString(payload.payoutToken),
        bytesLen,
        fields,
      ),
    )
    // One entrypoint transaction: the fee call plus these calls fill the 5-slot payload. All
    // operations land atomically or not at all.
    const batch = new BatchCall(deps.wallet as never, interactions as never[])

    let txHash
    try {
      // The wallet's default options are what resolve the sponsor-zk fee path; sending without
      // them falls through to pre-existing fee juice, which a normal account does not hold.
      // NO_WAIT is required for `send` to resolve to the tx handle — without it the call waits
      // for checkpointing and returns a receipt instead.
      const sendOptions = await deps.wallet.getDefaultSendOptions(deps.sender)
      txHash = (await batch.send({ ...sendOptions, wait: NO_WAIT })).txHash
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (/FeeUnavailable/i.test(message)) {
        throw new Error(
          "v4 exit: no fee payment method is available for the broadcast — the migration cannot " +
            "publish its refund until the wallet can pay for an L2 transaction",
        )
      }
      throw err
    }

    // Finality is measured against the block the broadcast landed in, so wait for the node to
    // report it mined rather than recording the tip at send time. A tip snapshot would read as
    // already-finalized on a fast chain and mark the operation stale before anyone could see it.
    // One transaction, one block — every operation in the batch shares it.
    const broadcastAtL2Block = await waitForInclusionBlock(deps.node, txHash.toString())

    return encoded.map(({ payload }) => ({
      unitKey: payload.unitKey,
      batch: payload.batch,
      operationId: computeOperationId(payload),
      broadcastAtL2Block,
      nullifiers: payload.nullifiers,
    }))
  })
}
