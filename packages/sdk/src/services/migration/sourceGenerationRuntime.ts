import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { buildMigrationExecutorCall } from "@obsidion/l1-contracts/migration_executor.js"
import type { SourceExecutorCall, SourceRefundRuntime } from "@obsidion/core/types"
import type { Address, Hex } from "viem"
import { sameAddress } from "../../oxide/address.js"
import type {
  FrozenMigrationRuntime,
  FrozenRefundRecipient,
  MigrationExecutorRoute,
} from "./FrozenMetadataMigrationSource.js"

const HEX = /^0x(?:[0-9a-fA-F]{2})*$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

const hex = (bytes: Buffer) => `0x${bytes.toString("hex")}`

/**
 * A source generation's refund runtime, read back into this release's types. This side selects
 * the executor call of each refund by its recipient's kind, on every call. An address refunds
 * through the source's plain withdrawal executor, in the encoding that the generation gives,
 * whether or not a route exists. A commitment refunds through the `route`'s `MigrationExecutor`;
 * without a route it is refused. Either way the refund pays no relayer tip, and its call is the
 * old portal's own refund.
 */
export function frozenRuntimeFromSourceGeneration(
  source: SourceRefundRuntime,
  beforeBuild?: () => void,
  route?: MigrationExecutorRoute,
): FrozenMigrationRuntime {
  const executorCall = async (recipient: FrozenRefundRecipient): Promise<SourceExecutorCall> => {
    if (typeof recipient !== "string") {
      if (!route)
        throw new Error(
          "No migration route serves this source, so it cannot refund under a commitment",
        )
      const call = buildMigrationExecutorCall({
        executor: EthAddress.fromString(route.executor),
        recipientCommitment: recipient.recipientCommitment,
      })
      return {
        executor: call.executor.toString(),
        userPayload: hex(call.userPayload),
        relayerPayload: hex(call.relayerPayload),
      }
    }
    const call = await source.plainExecutorCall(recipient, "0")
    if (![call.userPayload, call.relayerPayload].every((payload) => HEX.test(payload)))
      throw new Error("The source generation returned a malformed executor call")
    return call
  }
  return {
    // The route is bound per batch (`direct.executor`), never here: a route change then re-plans
    // unsent batches instead of halting the run.
    identity: source.identity,
    ...(route ? { migration: route } : {}),
    validate: (destinationAsset) => source.validate(destinationAsset),
    candidates: async (opts) => {
      const { waiting, ...read } = await source.candidates(opts)
      return {
        ...read,
        maxBatchAmount: BigInt(read.maxBatchAmount),
        ...(waiting === undefined ? {} : { waiting: BigInt(waiting) }),
      }
    },
    build: async (selection, recipient) => {
      beforeBuild?.()
      const built = await source.build(selection, await executorCall(recipient))
      const { target, calldata } = built.operation
      if (!ADDRESS.test(target) || !HEX.test(calldata))
        throw new Error("The source generation returned a malformed refund call")
      const amount = BigInt(built.amount)
      if (amount <= 0n) throw new Error("The source generation's refund moves nothing")
      if (typeof recipient !== "string" && route && !sameAddress(target, route.sourcePortal))
        throw new Error("The source generation's refund does not call the route's source portal")
      return { amount, call: { to: target as Address, data: calldata as Hex } }
    },
    refunded: (ids) => source.refunded(ids),
  }
}
