import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { L1OperationCondition } from "@oxide/oxide-lib/l1_operation_calldata.js"
import type { SourceRefundRuntime } from "@obsidion/core/types"
import type { FrozenMigrationRuntime } from "./FrozenMetadataMigrationSource.js"

const HEX = /^0x(?:[0-9a-fA-F]{2})*$/

/** A source generation's refund runtime, read back into this release's types. */
export function frozenRuntimeFromSourceGeneration(
  source: SourceRefundRuntime,
): FrozenMigrationRuntime {
  return {
    identity: source.identity,
    ...(source.fundingAmount && {
      fundingAmount: async (amount: bigint) => BigInt(await source.fundingAmount!(String(amount))),
    }),
    ...(source.sourceAmount && {
      sourceAmount: async (amount: bigint) => BigInt(await source.sourceAmount!(String(amount))),
    }),
    validate: (destinationAsset) => source.validate(destinationAsset),
    candidates: async (opts) => {
      const read = await source.candidates(opts)
      return { ...read, maxBatchAmount: BigInt(read.maxBatchAmount) }
    },
    build: async (selection, recipient, relayerTip) => {
      const built = await source.build(selection, recipient, relayerTip.toString())
      const { target, payoutToken, calldata } = built.operation
      if (!HEX.test(calldata)) throw new Error("The source generation returned malformed calldata")
      return {
        amount: BigInt(built.amount),
        operation: {
          target: EthAddress.fromString(target),
          payoutToken: EthAddress.fromString(payoutToken),
          calldata: Buffer.from(calldata.slice(2), "hex"),
          condition: L1OperationCondition.immediate(),
        },
      }
    },
    refunded: (ids) => source.refunded(ids),
  }
}
