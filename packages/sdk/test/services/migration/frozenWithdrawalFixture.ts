/**
 * A frozen source opened for a withdrawal, over the rail fixture's fakes. Its destination publishes
 * no migration route, which a withdrawal never needs.
 */
import type { Address } from "viem"
import type { FrozenRefundCandidate } from "../../../src/services/migration/FrozenMetadataMigrationSource.js"
import { FrozenWithdrawalSource } from "../../../src/services/migration/FrozenWithdrawalSource.js"
import { addr, OWNER, REFUND, refundCall } from "./frozenSourceFixture.js"
import { GATE, migrationRailFixture } from "./migrationRailFixture.js"

/** A swept deposit the old portal holds. */
export const deposit = (id: string, amount: bigint) => ({
  id,
  amount: String(amount),
  kind: "frozen-deposit" as const,
  leafIndex: `${id}-leaf`,
})

/**
 * The source holds `candidates`, less those in `held.refunded`, whose refund ran on L1. Its rail
 * relays only the old portal's refund, and its refunds call `target`. A source that runs beside
 * another one of the account takes the rail they share as `shared`.
 */
export async function frozenWithdrawalFixture(
  candidates: FrozenRefundCandidate[],
  {
    target = REFUND.to,
    shared,
  }: { target?: Address; shared?: Awaited<ReturnType<typeof migrationRailFixture>> } = {},
) {
  const rail = shared ?? (await migrationRailFixture([REFUND]))
  const held = { candidates, waiting: 0n, refunded: new Set<string>() }
  const source = new FrozenWithdrawalSource({
    owner: OWNER,
    runtime: {
      identity: "frozen",
      validate: async () => {},
      candidates: async () => ({
        maxNotesPerBatch: 2,
        maxBatchAmount: 1000n,
        candidates: held.candidates.filter((c) => !held.refunded.has(c.id)),
        waiting: held.waiting,
      }),
      build: async ({ ids }: { ids: string[] }) => ({
        amount: ids.reduce(
          (sum, id) => sum + BigInt(held.candidates.find((c) => c.id === id)!.amount),
          0n,
        ),
        call: { ...refundCall(ids), to: target },
      }),
      refunded: async (ids: string[]) => ids.every((id) => held.refunded.has(id)),
    },
    destinationAsset: addr("01"),
    migration: rail.rail,
    migrationGate: async () => GATE,
    client: rail.client,
    wallet: rail.wallet,
  } as never)
  return { ...rail, source, held }
}
