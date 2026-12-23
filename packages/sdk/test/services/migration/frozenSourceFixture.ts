/**
 * A frozen source on the migration route, over the rail fixture's fakes. A test plants batches and
 * receipts, runs the source, and reads the saved batches and the transactions it sent.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec-labs/stdlib/abi"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import type { Hex } from "viem"
import {
  FrozenMetadataMigrationSource,
  type FrozenRefundCandidate,
} from "../../../src/services/migration/FrozenMetadataMigrationSource.js"
import { migrationDirectCommitment } from "../../../src/services/migration/migrationDeposit.js"
import { SipaSelfResolver } from "../../../src/services/sipa/sipaSelfResolve.js"
import { GATE, migrationRailFixture, USER, type RelayedFunction } from "./migrationRailFixture.js"

export const addr = (byte: string) => `0x${byte.repeat(20)}` as `0x${string}`
export const ROUTE = {
  executor: addr("e1"),
  sourcePortal: addr("51"),
  destinationPortal: addr("de"),
}
export const OWNER = addr("0a")
/** The amount of every batch a test plants. */
export const AMOUNT = 100n
const DAY = 20_000
const REFUND_SELECTOR = 0x12345678
/** The old portal's refund function, as the migration rail relays it. */
export const REFUND: RelayedFunction = {
  to: ROUTE.sourcePortal,
  selector: REFUND_SELECTOR,
  cap: RELAY_GAS_LIMITS.MIGRATION_CAP,
}

/** The old portal's refund of `ids`, as the fake runtime proves it. */
export const refundCall = (ids: string[]) => ({
  to: ROUTE.sourcePortal,
  data: `0x12345678${Buffer.from(ids.join(",")).toString("hex").padEnd(64, "0")}` as Hex,
})

const announcement = FunctionCall.from({
  name: "notify_sipa_recipient",
  to: AztecAddress.fromNumberUnsafe(3),
  selector: FunctionSelector.fromField(new Fr(1)),
  type: FunctionType.PRIVATE,
  isStatic: false,
  hideMsgSender: false,
  args: [],
})

/**
 * The source holds `candidates`. Its own rail relays only the old portal's refund, and each send
 * takes the next hash, starting at `firstHash`. A source that runs beside another run of the
 * account takes the rail they share as `shared`.
 */
export async function frozenSourceFixture(
  candidates: FrozenRefundCandidate[] = [],
  firstHash = 1,
  shared?: Awaited<ReturnType<typeof migrationRailFixture>>,
) {
  const rail = shared ?? (await migrationRailFixture([REFUND], { firstHash }))
  const saved = new Map<string, MigrationFundingBatch>()
  const held = {
    candidates,
    waiting: 0n,
    /** The refund ids whose refund ran on L1. */
    refunded: new Set<string>(),
    /** What the deposit rail claimed under each commitment that `claimedUnder` does not name. */
    claimed: 0n,
    claimedUnder: new Map<string, bigint>(),
    /** The selections the runtime proved, in order. */
    proven: [] as string[][],
  }
  const selfResolver = new SipaSelfResolver({ stealthScalar: 11n, selfSipaKey: new Fr(7n) })
  const make = () =>
    new FrozenMetadataMigrationSource({
      owner: OWNER,
      runtime: {
        identity: "frozen",
        migration: ROUTE,
        validate: async () => {},
        candidates: async () => ({
          maxNotesPerBatch: 2,
          maxBatchAmount: 10n ** 30n,
          // A refund that ran leaves nothing to refund.
          candidates: held.candidates.filter((c) => !held.refunded.has(c.id)),
          waiting: held.waiting,
        }),
        build: async ({ ids }: { ids: string[] }) => {
          held.proven.push(ids)
          const amounts = ids.map((id) => held.candidates.find((c) => c.id === id)!.amount)
          return { amount: amounts.reduce((sum, a) => sum + BigInt(a), 0n), call: refundCall(ids) }
        },
        refunded: async (ids: string[]) => ids.every((id) => held.refunded.has(id)),
      },
      directDepositClaimed: async (commitment: string) =>
        held.claimedUnder.get(commitment) ?? held.claimed,
      destinationAsset: addr("55"),
      destination: {
        portal: ROUTE.destinationPortal,
        generation: { depositSIPAFactory: addr("fa") },
        rollupVersion: 5n,
      },
      selfResolver,
      token: {
        methods: {
          notify_sipa_recipient: () => ({ request: async () => ({ calls: [announcement] }) }),
        },
      },
      migration: rail.rail,
      migrationGate: async () => GATE,
      client: rail.client,
      wallet: rail.wallet,
      batches: {
        get: async (id: string) => saved.get(id),
        set: async (id: string, batch: MigrationFundingBatch) => {
          saved.set(id, structuredClone(batch))
        },
      },
    } as never)
  const source = make()
  /** A planned batch of the refund id `n<nonce>`, whose commitment the account derives. */
  const batch = async (
    nonce: number,
    over: Partial<MigrationFundingBatch> = {},
  ): Promise<MigrationFundingBatch> => {
    const { recipientCommitment } = await migrationDirectCommitment(
      { selfResolver, recipient: USER, recoveryAccount: OWNER },
      DAY,
      nonce,
    )
    return {
      binding: source.identity,
      recipient: recipientCommitment,
      amount: String(AMOUNT),
      exitFee: "0",
      fromBlock: "1",
      sourceSelection: [`n${nonce}`],
      sourceKind: "frozen-deposit",
      direct: { executor: ROUTE.executor, day: DAY, nonce, recipientCommitment },
      ...over,
    }
  }
  return { ...rail, source, make, saved, held, batch }
}
