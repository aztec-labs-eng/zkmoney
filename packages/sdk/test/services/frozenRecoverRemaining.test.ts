import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { WITHDRAW_RELAYER_TIP as TIP } from "@obsidion/core/constants"
import type { MigrationFundingBatch } from "@obsidion/core/types"

const draws = vi.hoisted(() => ({ next: 0 }))
vi.mock("../../src/services/metadataMigration.js", async (original) => ({
  ...(await original<typeof import("../../src/services/metadataMigration.js")>()),
  readOrdinaryDepositFee: async () => 2n,
}))
vi.mock("../../src/services/migrationDeposit.js", () => ({
  migrationSipaCoordinates: () => ({ day: 1, nonce: ++draws.next }),
  resolveMigrationDeposit: async (_c: unknown, day: number, nonce: number) => ({
    sipaAddress: `0x${String(nonce).padStart(40, "0")}`,
    resolution: { messageSecret: { day, nonce } },
  }),
  migrationDepositCalls: async () => [],
  receiveMigrationSweeps: async () => false,
}))
vi.mock("@oxide/oxide-client/broadcaster_calls.js", () => ({
  broadcastL1Operation: () => ({ request: async () => ({ calls: [] }) }),
}))
vi.mock("../../src/feePaymentMethod/claimSponsoredCall.js", () => ({
  buildClaimSponsorPayload: async () => ({}),
}))
vi.mock("../../src/feePaymentMethod/claimFpcBatchGas.js", () => ({
  claimFpcSponsoredFee: () => ({}),
}))

const { FrozenMetadataMigrationSource } = await import(
  "../../src/services/FrozenMetadataMigrationSource.js"
)

function fixture() {
  const saved = new Map<string, MigrationFundingBatch>()
  const build = vi.fn(async (_selection: unknown, recipient: string) => ({
    amount: 20n * TIP,
    operation: { target: recipient, payoutToken: recipient, calldata: "0x1234" as const },
  }))
  const sendTx = vi.fn(
    async (_payload: unknown, opts: { onTxHash(hash: string): Promise<void> }) => {
      await opts.onTxHash("0xbatch")
    },
  )
  const source = new FrozenMetadataMigrationSource({
    runtime: {
      identity: "frozen",
      validate: async () => {},
      candidates: async () => ({
        maxNotesPerBatch: 2,
        maxBatchAmount: 1000n * TIP,
        candidates: [{ id: "large", amount: String(20n * TIP), kind: "note" }],
      }),
      build,
      refunded: async () => false,
    },
    destinationAsset: "0x0000000000000000000000000000000000000001",
    destination: { portal: "0x01", factory: "0x01", rollupVersion: 5n },
    registered: { user: AztecAddress.ZERO, policy: {} },
    client: { getBlockNumber: async () => 1n, call: async () => ({}) },
    wallet: { node: {}, sendTx },
    batches: {
      get: async (id: string) => saved.get(id),
      set: async (id: string, batch: MigrationFundingBatch) => {
        saved.set(id, structuredClone(batch))
      },
    },
  } as never)
  return { source, saved, build, sendTx }
}

beforeEach(() => {
  draws.next = 0
})

describe("recovering a remaining batch", () => {
  it("saves the batch and its coordinates before its approval, so a retry rebuilds the same one", async () => {
    const { source, saved, build } = fixture()
    build.mockRejectedValueOnce(new Error("The operation either timed out or was not allowed"))

    await expect(source.recoverRemaining()).rejects.toThrow("not allowed")
    expect(saved.get("remaining-0")).toMatchObject({ day: 1, nonce: 1 })

    await source.recoverRemaining()
    expect(draws.next).toBe(1)
    expect(build.mock.calls.map(([, recipient]) => recipient)).toEqual([
      saved.get("remaining-0")!.recipient,
      saved.get("remaining-0")!.recipient,
    ])
    expect(saved.get("remaining-0")!.broadcastTx).toBe("0xbatch")
  })

  it("records no hash, so submits nothing, once cancelled while the batch is proven", async () => {
    const { source, saved } = fixture()
    const cancel = new AbortController()
    cancel.abort()

    await expect(source.recoverRemaining(cancel.signal)).rejects.toThrow()

    expect(saved.get("remaining-0")!.broadcastTx).toBeUndefined()
  })
})
