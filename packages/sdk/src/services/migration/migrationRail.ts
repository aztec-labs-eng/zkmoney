import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { WalletError } from "@obsidion/core/errors"
import type { TrackedRelay } from "@obsidion/core/types"
import type { PublicClient } from "viem"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
} from "../../feePaymentMethod/claimFpc/claimSponsoredCall.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { RelayQuoteReads } from "../../relay/relayQuote.js"
import {
  buildSponsoredRelays,
  type PlannedRelay,
  type RequestedRelay,
} from "../../relay/sponsoredRelays.js"
import { hasClaimFpcAllowance } from "../claimFpc/claimSponsor.js"
import type { MigrationGateWitness, UpgradeRailContext } from "./metadataMigration.js"
import { bootstrapKeySubscribed } from "../claimFpc/bootstrapKeySubscription.js"

export interface UpgradeRailOptions {
  wallet: ObsidionWallet
  /** L1: a relay request is priced at its fees. */
  client: PublicClient
  claimBaseFee: RelayQuoteReads["claimBaseFee"]
  rail: UpgradeRailContext
  /** The gate's witness, for the batch that opens the allowance. Absent: another flow opens it. */
  gate?: () => Promise<MigrationGateWitness>
}

/** One sponsored transaction of an upgrade: L2 calls, then the L1 calls it asks relayers to run. */
export interface UpgradeBatch {
  calls: FunctionCall[]
  relays: readonly PlannedRelay[]
}

/** `request` as a record tracks it, as the one after `attempt` expired ones. */
export function trackedRelay(request: RequestedRelay, attempt: number): TrackedRelay {
  return { requestId: request.requestId, deadline: Number(request.deadline), attempt }
}

/**
 * An upgrade's batches on one rail of the destination's ClaimFPC. An account's first batch opens
 * its allowance with the rail's gate, and each later one spends the note the one before left, so a
 * batch is built only once the one before is mined.
 */
export class UpgradeRail {
  constructor(private readonly o: UpgradeRailOptions) {}

  /** Whether the account holds an allowance note on the rail. */
  held(): Promise<boolean> {
    const { wallet, rail } = this.o
    return hasClaimFpcAllowance(wallet, rail.fpcAddress, rail.fpcArtifact, rail.user, rail.railId)
  }

  /** The batch's payload and its relays' requests, priced at L1's fees now. It sends nothing. */
  async build(
    batch: UpgradeBatch,
  ): Promise<{ payload: ExecutionPayload; requests: RequestedRelay[] }> {
    const { wallet, client, claimBaseFee, rail } = this.o
    const requested = await buildSponsoredRelays(
      wallet,
      { l1: client, claimBaseFee },
      rail,
      batch.relays,
    )
    const common = {
      fpcAddress: rail.fpcAddress,
      fpcArtifact: rail.fpcArtifact,
      railId: rail.railId,
      user: rail.user,
      innerCalls: [...batch.calls, ...requested.calls],
      charge: requested.charge,
    }
    const payload = (await this.held())
      ? await buildClaimSponsorPayload(common)
      : await buildClaimSubscribePayload({ ...common, gate: await this.openingGate() })
    return { payload, requests: requested.requests }
  }

  /** The gate's witness, unless its key already subscribed: a key subscribes once on a rail. */
  private async openingGate(): Promise<MigrationGateWitness> {
    const { wallet, rail } = this.o
    if (!this.o.gate) throw new Error("The account holds no allowance on this rail")
    const gate = await this.o.gate()
    if (await bootstrapKeySubscribed(wallet.node, rail.fpcAddress, gate.keyWitness, rail.railId)) {
      throw new WalletError(
        "migration.allowanceSpent",
        "The account's key already subscribed on this rail, and this wallet holds no allowance note for the account",
      )
    }
    return gate
  }

  /**
   * Sends `batch`, and resolves once it is mined. `onTxHash` gets the hash and the batch's
   * requests, and resolves durably before the transaction reaches the node.
   */
  async send(
    batch: UpgradeBatch,
    opts: {
      operationId?: string
      onTxHash(txHash: string, requests: RequestedRelay[]): Promise<void>
    },
  ) {
    const { wallet, rail } = this.o
    const { payload, requests } = await this.build(batch)
    return wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: rail.user,
      additionalScopes: [rail.user],
      operationId: opts.operationId,
      onTxHash: (txHash: string) => opts.onTxHash(txHash, requests),
    })
  }
}
