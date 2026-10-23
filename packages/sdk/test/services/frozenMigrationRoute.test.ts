import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { decodeMigrationPayload } from "@oxide/oxide-lib/migration_executor.js"
import { L1OperationCondition } from "@oxide/oxide-lib/l1_operation_calldata.js"

const h = vi.hoisted(() => ({
  frozenNotes: vi.fn(),
  buildNotesRefund: vi.fn(async (_ctx: unknown, _args: unknown) => "0xabcd" as `0x${string}`),
  readStatus: vi.fn(),
}))
vi.mock("@oxide/refund-proof/frozen_notes_refund/artifact.js", () => ({
  RefundCircuit: { bytecode: "0x" },
}))
vi.mock("@oxide/refund-proof/frozen_deposit_refund/artifact.js", () => ({
  FrozenDepositRefundCircuit: { bytecode: "0x" },
}))
vi.mock("@oxide/refund-proof/unprocessed_deposit_refund/artifact.js", () => ({
  UnprocessedDepositRefundCircuit: { bytecode: "0x" },
}))
vi.mock("@oxide/oxide-client/frozen_notes.js", () => ({
  getRefundableFrozenNotes: h.frozenNotes,
}))
vi.mock("@oxide/oxide-lib/hash.js", () => ({
  computeNoteNullifier: async (provenNoteHash: Fr) => provenNoteHash,
}))
vi.mock("@oxide/oxide-client/atlatl/refund.js", () => ({
  buildRefundFrozenNotesCalldata: h.buildNotesRefund,
}))
vi.mock("@oxide/l1-contracts/migration.js", async (original) => ({
  ...(await original<typeof import("@oxide/l1-contracts/migration.js")>()),
  readMigrationSubsidyStatus: h.readStatus,
}))

const { FrozenRefundMigrationRuntime, migrationRouteFor } = await import(
  "../../src/services/FrozenRefundMigrationRuntime.js"
)
const { MigrationSubsidyNotReadyError } = await import(
  "../../src/services/FrozenMetadataMigrationSource.js"
)

const addr = (byte: string) => `0x${byte.repeat(20)}` as `0x${string}`
const SOURCE = addr("51")
const DEST = addr("de")
const EXECUTOR = addr("e1")
const SUBSIDY = addr("5b")
const DAI = addr("da")
const PLAIN = addr("9a")
const COMMITMENT = new Fr(1234n).toString() as `0x${string}`
const NOW = 10_000n

const route = {
  executor: EXECUTOR,
  subsidy: SUBSIDY,
  payoutToken: DAI,
  sourcePortal: SOURCE,
  destinationPortal: DEST,
}

const status = (over: Record<string, unknown> = {}) => ({
  subsidy: SUBSIDY,
  token: DAI,
  tokenDecimals: 18,
  balance: 10n ** 21n,
  config: {
    targetRelayerProfit: 10n ** 18n,
    maxSubsidyPerOperation: 10n ** 20n,
    minMigratedAmount: 100n,
  },
  sourcePortal: SOURCE,
  sourceFrozen: true,
  destinationPortal: DEST,
  executor: EXECUTOR,
  operationExecutorCodeHash: `0x${"00".repeat(32)}`,
  gasCeilings: { withdrawal: 1n, frozenNotes: 500_000n, frozenDeposit: 1n, unprocessedDeposit: 1n },
  freshBalanceGas: 30_000n,
  priceFeed: { address: addr("fe"), answer: 3000n * 10n ** 8n, decimals: 8, updatedAt: NOW - 60n },
  ...over,
})

function makeRuntime(migration?: typeof route) {
  const portalAddress = EthAddress.fromString(SOURCE)
  const rollup = EthAddress.fromString(addr("77"))
  const tokenAddress = AztecAddress.fromBigIntUnsafe(5n)
  const owner = { address: { equals: () => true, toString: () => "owner" } }
  const client = {
    getBlock: vi.fn(async () => ({ number: 1n, timestamp: NOW, baseFeePerGas: 10n ** 9n })),
    getGasPrice: vi.fn(async () => 2n * 10n ** 9n),
  }
  const options = {
    node: {
      getNodeInfo: async () => ({
        nodeVersion: "6.0.0",
        rollupVersion: 1,
        l1ContractAddresses: { rollupAddress: rollup },
      }),
      getBlockNumber: async () => 10,
    },
    pxe: {},
    token: { address: tokenAddress },
    portal: {
      address: portalAddress,
      client,
      getTxAmountCap: async () => 10n ** 24n,
      getUnderlying: async () => EthAddress.fromString(addr("55")),
      getL2Token: async () => tokenAddress,
      getRollup: async () => rollup,
      getRollupVersion: async () => 1n,
      isFrozen: async () => true,
    },
    rollup: rollup.toString(),
    rollupVersion: 1n,
    owner,
    resolveSpendMetadata: async () => ({ masterNullifierHidingKey: new Fr(9n) }),
    depositMetadata: { ownerAddressPreimage: { address: owner.address } },
    depositDescriptors: async () => [],
    executor: EthAddress.fromString(migration ? EXECUTOR : PLAIN),
    tipRecipient: EthAddress.fromString(addr("0e")),
    ...(migration ? { migration } : {}),
  }
  return { runtime: new FrozenRefundMigrationRuntime(options as never), client, options }
}

const NOTE_ID = new Fr(11n).toString()

beforeEach(() => {
  h.frozenNotes.mockReset()
  h.frozenNotes.mockResolvedValue([{ provenNoteHash: new Fr(11n), amount: new Fr(1_000n) }])
  h.buildNotesRefund.mockClear()
  h.readStatus.mockReset()
  h.readStatus.mockResolvedValue(status())
})

describe("migrationRouteFor", () => {
  const deployment = (variables: Record<string, string>) => ({
    bridges: [{ id: "brg-susds-v6", portal: DEST }],
    features: [
      {
        id: "fea-migration-susds",
        project: "migration",
        bridges: { destination: "brg-susds-v6" },
        contracts: { migrationExecutor: EXECUTOR, migrationExecutorSubsidy: SUBSIDY },
        variables,
      },
    ],
  })

  it("takes the executor route when the destination publishes a feature for the source portal", () => {
    const found = migrationRouteFor(
      deployment({
        sourcePortal: SOURCE.toUpperCase().replace("0X", "0x"),
        payoutToken: DAI,
      }) as never,
      SOURCE,
      DEST,
    )
    expect(found).toEqual(route)
  })

  it("keeps the plain route for a source without a feature, or with no destination deployment", () => {
    expect(
      migrationRouteFor(
        deployment({ sourcePortal: addr("99"), payoutToken: DAI }) as never,
        SOURCE,
        DEST,
      ),
    ).toBeUndefined()
    expect(migrationRouteFor({ bridges: [] } as never, SOURCE, DEST)).toBeUndefined()
    expect(migrationRouteFor(undefined, SOURCE, DEST)).toBeUndefined()
  })

  it("refuses a feature that deposits into another portal", () => {
    expect(() =>
      migrationRouteFor(
        deployment({ sourcePortal: SOURCE, payoutToken: DAI }) as never,
        SOURCE,
        addr("01"),
      ),
    ).toThrow("does not deposit into the destination portal")
  })
})

describe("FrozenRefundMigrationRuntime on the migration route", () => {
  it("targets the subsidy, pays out in the feature's token, and deposits under the commitment with no tip", async () => {
    const { runtime } = makeRuntime(route)
    const built = await runtime.build(
      { kind: "note", ids: [NOTE_ID] },
      { recipientCommitment: COMMITMENT },
      0n,
    )

    expect(built.amount).toBe(1_000n)
    expect(built.operation.target.toString().toLowerCase()).toBe(SUBSIDY)
    expect(built.operation.payoutToken.toString().toLowerCase()).toBe(DAI)
    expect(built.operation.calldata.toString("hex")).toBe("abcd")
    expect(built.operation.condition).toEqual(L1OperationCondition.immediate())
    const { executorCall } = h.buildNotesRefund.mock.calls[0]![1] as {
      executorCall: { executor: EthAddress; userPayload: Buffer; relayerPayload: Buffer }
    }
    expect(executorCall.executor.toString().toLowerCase()).toBe(EXECUTOR)
    expect(executorCall.userPayload).toHaveLength(64)
    expect(executorCall.relayerPayload).toHaveLength(20)
    expect(executorCall.relayerPayload.equals(Buffer.alloc(20))).toBe(true)
    const payload = decodeMigrationPayload(executorCall.userPayload)
    expect(payload.recipientCommitment.toString()).toBe(COMMITMENT)
    expect(payload.relayerTip).toBe(0n)
  })

  it("refuses a tip or a deposit address on the migration route", async () => {
    const { runtime } = makeRuntime(route)
    await expect(
      runtime.build({ kind: "note", ids: [NOTE_ID] }, { recipientCommitment: COMMITMENT }, 1n),
    ).rejects.toThrow("pays no relayer tip")
    await expect(runtime.build({ kind: "note", ids: [NOTE_ID] }, addr("33"), 0n)).rejects.toThrow(
      "deposits under a commitment",
    )
  })

  it("keeps the plain route's operation for a source without a feature", async () => {
    const { runtime } = makeRuntime()
    expect(runtime.migration).toBeUndefined()
    const built = await runtime.build({ kind: "note", ids: [NOTE_ID] }, addr("33"), 10n)

    expect(built.operation.target.toString().toLowerCase()).toBe(SOURCE)
    expect(built.operation.payoutToken.toString().toLowerCase()).toBe(addr("55"))
    const { executorCall } = h.buildNotesRefund.mock.calls[0]![1] as {
      executorCall: { executor: EthAddress }
    }
    expect(executorCall.executor.toString().toLowerCase()).toBe(PLAIN)
    expect(h.readStatus).not.toHaveBeenCalled()
  })

  it("keeps the plain route's identity, and binds the migration route's to its subsidy", () => {
    const plain = makeRuntime().runtime.identity
    expect(makeRuntime().runtime.identity).toBe(plain)
    expect(makeRuntime(route).runtime.identity).not.toBe(plain)
  })

  it("reads the subsidy once for validation and proofs, and again right before a broadcast", async () => {
    const { runtime } = makeRuntime(route)
    await runtime.validate(addr("55"))
    await runtime.build({ kind: "note", ids: [NOTE_ID] }, { recipientCommitment: COMMITMENT }, 0n)
    expect(await runtime.minimumMigratedAmount()).toBe(100n)
    expect(h.readStatus).toHaveBeenCalledTimes(1)

    await runtime.assertMigrationReady({ kind: "note", ids: [NOTE_ID] }, 1_000n)
    expect(h.readStatus).toHaveBeenCalledTimes(2)
  })

  it("keeps the terms it read first, and takes only the state from a fresh read", async () => {
    const { runtime } = makeRuntime(route)
    await runtime.validate(addr("55"))
    // A fresh read that also reports other terms changes nothing but the state.
    h.readStatus.mockResolvedValue(
      status({ executor: addr("01"), gasCeilings: { frozenNotes: 0n }, balance: 0n }),
    )
    await expect(
      runtime.assertMigrationReady({ kind: "note", ids: [NOTE_ID] }, 1_000n),
    ).rejects.toThrow("The subsidy balance 0 is below the estimated payout")
    await runtime.validate(addr("55"))
    expect(h.readStatus).toHaveBeenCalledTimes(2)
  })

  it("surfaces the subsidy's reasons when it would not pay the relayer", async () => {
    const { runtime } = makeRuntime(route)
    h.readStatus.mockResolvedValue(
      status({
        balance: 0n,
        priceFeed: { address: addr("fe"), answer: 3000n * 10n ** 8n, decimals: 8, updatedAt: 1n },
      }),
    )
    const error = await runtime
      .assertMigrationReady({ kind: "note", ids: [NOTE_ID] }, 50n)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(MigrationSubsidyNotReadyError)
    const { reasons, message } = error as InstanceType<typeof MigrationSubsidyNotReadyError>
    expect(reasons).toEqual([
      "The migrated amount 50 is below the subsidy minimum 100.",
      "The price feed answer is stale, so the subsidy pays nothing.",
      expect.stringContaining("The subsidy balance 0 is below the estimated payout"),
    ])
    expect(message).toContain("is below the subsidy minimum 100")
  })

  it("proves nothing while the subsidy would not pay", async () => {
    const { runtime } = makeRuntime(route)
    h.readStatus.mockResolvedValue(status({ sourceFrozen: false }))
    await expect(
      runtime.build({ kind: "note", ids: [NOTE_ID] }, { recipientCommitment: COMMITMENT }, 0n),
    ).rejects.toThrow("The old portal is not frozen")
  })

  it("refuses a subsidy that serves another executor, portal or payout token", async () => {
    for (const over of [
      { executor: addr("01") },
      { sourcePortal: addr("01") },
      { destinationPortal: addr("01") },
      { token: addr("01") },
    ]) {
      h.readStatus.mockResolvedValue(status(over))
      await expect(makeRuntime(route).runtime.validate(addr("55"))).rejects.toThrow(
        "does not serve this source and destination",
      )
    }
  })

  it("refuses an executor that is not the route's", () => {
    expect(() => makeRuntime({ ...route, executor: addr("01") })).toThrow("not the migration route")
  })
})
