import type { TrackedRelay } from "@obsidion/core/types"
import type { Address } from "viem"
import {
  migrationRefundGasLimit,
  MINIMUM_RELAYED_REFUND,
  refundedDeposits,
  selectFrozenBatch,
  type FrozenMigrationRuntime,
  type MetadataMigrationSourceOptions,
  type RefundedDeposit,
} from "./FrozenMetadataMigrationSource.js"
import type { MetadataMigrationSource, MigrationSendGate } from "./MetadataMigrationService.js"
import { trackedRelay, UpgradeRail } from "./migrationRail.js"

type Options = Pick<
  MetadataMigrationSourceOptions,
  "client" | "claimBaseFee" | "wallet" | "migration" | "migrationGate" | "owner"
> & {
  /** The source's refund runtime. It needs no migration route. */
  runtime: FrozenMigrationRuntime
  /** The destination portal's asset, which the source portal must hold. */
  destinationAsset: Address
}

/** A refund to an L1 address, asked of a relayer. `txHash` is the L2 transaction that asked. */
export interface FrozenAddressRefund {
  ids: string[]
  deposits: RefundedDeposit[]
  amount: bigint
  txHash: string
  /** The relay request that runs the refund. */
  relay: TrackedRelay
}

const NO_UPGRADE = "A frozen source opened for a withdrawal moves nothing in an upgrade run"

/**
 * A frozen source opened to withdraw its funds to L1 in place of the upgrade. Each refund goes to an
 * address through the source's own withdrawal executor, so a withdrawal needs no migration route
 * and works while the destination publishes none. An upgrade run moves a frozen source only through
 * {@link FrozenMetadataMigrationSource}, and this source refuses one.
 */
export class FrozenWithdrawalSource implements MetadataMigrationSource {
  readonly identity: string
  readonly fundsOnly = true
  private readonly rail: UpgradeRail

  constructor(private readonly o: Options) {
    this.identity = o.runtime.identity
    this.rail = new UpgradeRail({
      wallet: o.wallet,
      client: o.client,
      claimBaseFee: o.claimBaseFee,
      rail: o.migration,
      gate: o.migrationGate,
    })
  }

  /** The refund runtime, for a withdrawal the user submits on L1. */
  get runtime(): FrozenMigrationRuntime {
    return this.o.runtime
  }

  /**
   * Withdraw with no ETH: refund every batch to the L1 address `to`, which receives each refund
   * whole. Each batch is one transaction on the migration rail that asks a relayer to call the old
   * portal's refund. Each send waits for L2 inclusion, not for the refund on L1. A batch never
   * takes an id in `skip`, such as one sent earlier whose refund has not run yet. `attempt` gives
   * how many requests for a refund of `ids` expired unrun, so its next one offers more. `onSent`
   * runs once a refund is submitted, before its inclusion, and must save it: a send whose receipt
   * read fails may still land.
   */
  async refundTo(
    to: Address,
    {
      skip = new Set<string>(),
      attempt = () => 0,
      onSent,
      signal,
      gate = (step) => step(),
    }: {
      skip?: ReadonlySet<string>
      attempt?: (ids: readonly string[]) => number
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
        minimumAmount: MINIMUM_RELAYED_REFUND,
      })
      if (!batch)
        return { sent, stranded: left.reduce((sum, c) => sum + BigInt(c.amount), 0n), waiting }
      const { amount, call } = await o.runtime.build(batch, to)
      // A refund that would revert on L1 must not spend the rail's allowance.
      await o.client.call({ account: o.owner, to: call.to, data: call.data })
      const asked = attempt(batch.ids)
      const relay = {
        call,
        gasLimit: migrationRefundGasLimit(batch.kind, batch.ids.length),
        attempt: asked,
      }
      await gate(async (operationId, opSent) => {
        signal?.throwIfAborted()
        await this.rail.send(
          { calls: [], relays: [relay] },
          {
            operationId,
            onTxHash: async (txHash, requests) => {
              batch.ids.forEach((id) => taken.add(id))
              const refund = {
                ids: batch.ids,
                deposits: refundedDeposits(candidates, batch.ids),
                amount,
                txHash,
                relay: trackedRelay(requests[0]!, asked),
              }
              sent.push(refund)
              await onSent?.(refund)
              await opSent?.(txHash)
            },
          },
        )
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
