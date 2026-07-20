/**
 * Broadcast one v4 exit payload as a v5 L2 transaction.
 *
 * The payload is built with the frozen v4 fork bound; this runs after the canonical toolchain is
 * restored, because the broadcast is an ordinary v5 transaction proved on the v5 stack. The two
 * windows are what make the exit work in one binary — see `generationToolchain`'s lease.
 */

import { AztecAddress } from "@aztec/aztec.js/addresses"
import { EthAddress } from "@aztec/foundation/eth-address"
import { encodePacked, keccak256, type Hex } from "viem"
import { encodeL1OperationCalldata } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { SIPABroadcasterContract } from "@obsidion/sdk"

import type { MobileV4ExitPayload } from "./v4StackDeps"
import { getGenerationSipaBroadcasterArtifact } from "../platform/oxide/sipaBroadcasterArtifact"
import {
  isCanonicalToolchainActive,
  withCanonicalToolchainLease,
} from "../platform/generationToolchain"

/** A single exit request measures ~9,572 B; anything larger is a payload-shape change. */
const EXPECTED_TIER_METHOD = "broadcast_l1_operation_16k"

export interface BroadcastExitOperationDeps {
  /** The user's canonical v5 wallet — the broadcast is sent from their own account. */
  wallet: unknown
  node: { getContract(address: AztecAddress): Promise<unknown> }
  /** `l2SipaBroadcaster` from the canonical oxide manifest tuple. */
  broadcasterAddress: string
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

/** Register the broadcaster in the PXE. `at()` is a pure wrapper — it registers nothing. */
async function registerBroadcaster(
  deps: BroadcastExitOperationDeps,
  address: AztecAddress,
): Promise<SIPABroadcasterContract> {
  const instance = await deps.node.getContract(address)
  if (!instance) {
    throw new Error(`v4 exit: SIPABroadcaster not found on the canonical node at ${address.toString()}`)
  }
  const wallet = deps.wallet as { registerContract(i: unknown, a: unknown): Promise<void> }
  const artifact = getGenerationSipaBroadcasterArtifact()
  await wallet.registerContract(instance, artifact)
  return SIPABroadcasterContract.at(address, artifact as never, deps.wallet as never)
}

export async function broadcastExitOperation(
  deps: BroadcastExitOperationDeps,
  payload: MobileV4ExitPayload,
): Promise<BroadcastedOperation> {
  // The artifact loader is no protection here: it selects on the static canonical manifest value
  // and memoizes, so it hands back the v5 artifact whichever fork is bound. Assert the binding.
  if (!isCanonicalToolchainActive()) {
    throw new Error(
      "v4 exit: refusing to broadcast while the frozen toolchain is bound — the broadcast is a v5 " +
        "transaction and would be proved on the v4 fork",
    )
  }

  const calldata = Buffer.from(payload.calldata.replace(/^0x/, ""), "hex")
  const { tier, bytesLen, fields } = encodeL1OperationCalldata(calldata)
  if (tier.method !== EXPECTED_TIER_METHOD) {
    // A larger tier means more field arguments on a private call — a materially bigger circuit to
    // prove on device. Fail loudly rather than silently paying for it.
    throw new Error(
      `v4 exit: payload is ${calldata.length} bytes and selected ${tier.method}; the exit is sized ` +
        `for ${EXPECTED_TIER_METHOD} and its cost model assumes it`,
    )
  }

  return withCanonicalToolchainLease(async () => {
    const broadcaster = await registerBroadcaster(
      deps,
      AztecAddress.fromStringUnsafe(deps.broadcasterAddress),
    )
    // The encoder owns the tier→method mapping; dispatching on `tier.method` is the same call
    // oxide-client's `broadcastL1Operation` makes. Inlined because that module ships only as
    // TypeScript source in the vendored workspace — importing it would mean building the vendored
    // yarn tree in-tree, which mixes module realms and breaks cross-package instanceof.
    const interaction = (broadcaster.methods as Record<string, (...a: unknown[]) => unknown>)[
      tier.method
    ](
      EthAddress.fromString(payload.target),
      EthAddress.fromString(payload.payoutToken),
      bytesLen,
      fields,
    ) as { send(): { wait(): Promise<{ blockNumber?: number | bigint }> } }

    let receipt
    try {
      receipt = await interaction.send().wait()
    } catch (err) {
      // First `.send()` ever issued against this contract — only `.simulate()` runs today, so the
      // sponsor-zk fee path is unexercised here and its failure is worth naming.
      const message = err instanceof Error ? err.message : String(err)
      if (/FeeUnavailable/i.test(message)) {
        throw new Error(
          "v4 exit: no fee payment method is available for the broadcast — the migration cannot " +
            "publish its refund until the wallet can pay for an L2 transaction",
        )
      }
      throw err
    }

    return {
      unitKey: payload.unitKey,
      batch: payload.batch,
      operationId: computeOperationId(payload),
      broadcastAtL2Block: Number(receipt.blockNumber ?? 0),
      nullifiers: payload.nullifiers,
    }
  })
}
