import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { broadcastL1Operation } from "@obsidion/app-client/broadcaster_calls.js"
import type { Address } from "viem"
import { buildClaimSponsorPayload } from "../../feePaymentMethod/claimFpc/claimSponsoredCall.js"
import { claimFpcSponsoredFee } from "../../feePaymentMethod/claimFpc/gas/claimFpcBatchGas.js"
import {
  refundedDeposits,
  selectFrozenBatch,
  type FrozenMigrationRuntime,
  type MetadataMigrationSourceOptions,
  type RefundedDeposit,
} from "./FrozenMetadataMigrationSource.js"
import type { MetadataMigrationSource, MigrationSendGate } from "./MetadataMigrationService.js"

type Options = Pick<
  MetadataMigrationSourceOptions,
  "client" | "wallet" | "broadcaster" | "registered" | "owner"
> & {
  /** The source's refund runtime. It needs no migration route. */
  runtime: FrozenMigrationRuntime
  /** The destination portal's asset, which the source portal must hold. */
  destinationAsset: Address
}

/** A refund to an L1 address, sent in a sponsored broadcast. `txHash` is the L2 transaction. */
export interface FrozenAddressRefund {
  ids: string[]
  deposits: RefundedDeposit[]
  amount: bigint
  txHash: string
}

const NO_UPGRADE = "A frozen source opened for a withdrawal moves nothing in an upgrade run"

/**
 * A frozen source opened to withdraw its funds to L1 in place of the upgrade. Each refund goes to an
 * address through the source's plain withdrawal executor, so a withdrawal needs no migration route
 * and works while the destination publishes none. An upgrade run moves a frozen source only through
 * {@link FrozenMetadataMigrationSource}, and this source refuses one.
 */
export class FrozenWithdrawalSource implements MetadataMigrationSource {
  readonly identity: string
  readonly fundsOnly = true

  constructor(private readonly o: Options) {
    this.identity = o.runtime.identity
  }

  /** The refund runtime, for a withdrawal the user submits on L1. */
  get runtime(): FrozenMigrationRuntime {
    return this.o.runtime
  }

  /**
   * Withdraw with no ETH: refund every batch to the L1 address `to`, each in a broadcast that the
   * account's recurring sponsorship pays. The relayer that runs a refund takes `relayerTip` from
   * it. Each send waits for L2 inclusion, not for the refund on L1. A batch never takes an id in
   * `skip`, such as one sent earlier whose refund has not run yet. `onSent` runs once a refund is
   * submitted, before its inclusion, and must save it: a send whose receipt read fails may still
   * land.
   */
  async refundTo(
    to: Address,
    relayerTip: bigint,
    {
      skip = new Set<string>(),
      onSent,
      signal,
      gate = (step) => step(),
    }: {
      skip?: ReadonlySet<string>
      onSent?: (batch: FrozenAddressRefund) => Promise<void> | void
      signal?: AbortSignal
      gate?: MigrationSendGate
    } = {},
  ) {
    const o = this.o
    await o.runtime.validate(o.destinationAsset)
    const sent: FrozenAddressRefund[] = []
    const taken = new Set(skip)
    for (let fresh = true; ; fresh = false) {
      signal?.throwIfAborted()
      const { candidates, waiting = 0n, ...limits } = await o.runtime.candidates({ fresh })
      const left = candidates.filter((c) => !taken.has(c.id))
      const batch = selectFrozenBatch({
        ...limits,
        candidates: left,
        minimumAmount: relayerTip + 1n,
      })
      if (!batch)
        return { sent, stranded: left.reduce((sum, c) => sum + BigInt(c.amount), 0n), waiting }
      const { amount, operation } = await o.runtime.build(batch, to, relayerTip)
      // A refund that would revert on L1 must not spend a sponsored send.
      await o.client.call({
        account: o.owner,
        to: operation.target.toString() as Address,
        data: `0x${operation.calldata.toString("hex")}`,
      })
      const innerCalls = (await broadcastL1Operation(o.broadcaster, operation).request()).calls
      const payload = await buildClaimSponsorPayload({ ...o.registered, innerCalls })
      await gate(async (operationId, opSent) => {
        signal?.throwIfAborted()
        await o.wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: o.registered.user,
          additionalScopes: [o.registered.user],
          fee: claimFpcSponsoredFee(o.registered.policy, innerCalls),
          operationId,
          onTxHash: async (txHash) => {
            batch.ids.forEach((id) => taken.add(id))
            const refund = {
              ids: batch.ids,
              deposits: refundedDeposits(candidates, batch.ids),
              amount,
              txHash,
            }
            sent.push(refund)
            await onSent?.(refund)
            await opSent?.(txHash)
          },
        })
      })
    }
  }

  state(): Promise<never> {
    return Promise.reject(new Error(NO_UPGRADE))
  }

  recoverRemaining(): Promise<never> {
    return Promise.reject(new Error(NO_UPGRADE))
  }

  remainingComplete(): Promise<never> {
    return Promise.reject(new Error(NO_UPGRADE))
  }
}
