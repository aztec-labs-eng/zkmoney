import { describe, expect, it, vi } from "vitest"

const chain = vi.hoisted(() => ({ recordCurrent: false, imported: true }))
vi.mock("../../src/services/metadataMigration.js", async (original) => ({
  ...(await original<typeof import("../../src/services/metadataMigration.js")>()),
  readMetadataUpdateFee: async () => 5n,
  readOrdinaryDepositFee: async () => 2n,
  readMetadataDestinationState: async () => (chain.recordCurrent ? "0xcurrent" : "0xstale"),
}))
vi.mock("@oxide/l1-contracts", async (original) => ({
  ...(await original<typeof import("@oxide/l1-contracts")>()),
  userRecordStateHash: () => "0xcurrent",
}))
vi.mock("../../src/services/claimSponsor.js", () => ({
  claimFpcSubscriptionUses: async () => 1,
  hasClaimFpcSubscription: async () => true,
}))
vi.mock("../../src/services/migrationDeposit.js", async (original) => ({
  ...(await original<typeof import("../../src/services/migrationDeposit.js")>()),
  receiveMigrationSweeps: async () => chain.imported,
}))
vi.mock("../../src/services/sipaClaim.js", async (original) => ({
  ...(await original<typeof import("../../src/services/sipaClaim.js")>()),
  readSweepEvents: async () => [{ txHash: "0xsweep", index: 1n }],
  readDepositMessageKey: async () => "0xkey",
}))
vi.mock("@aztec/aztec.js/messaging", () => ({ isL1ToL2MessageReady: async () => true }))
vi.mock("../../src/services/registrationMessage.js", async (original) => ({
  ...(await original<typeof import("../../src/services/registrationMessage.js")>()),
  findRegistrationMessage: async () => undefined,
}))
vi.mock("../../src/services/migrationBootstrap.js", async (original) => ({
  ...(await original<typeof import("../../src/services/migrationBootstrap.js")>()),
  claimFpcIdentitySubscribed: async () => true,
}))

import {
  MetadataMigrationService,
  type MetadataMigrationSource,
} from "../../src/services/MetadataMigrationService.js"

function service(state: "live" | "frozen", recordCurrent: boolean) {
  chain.recordCurrent = recordCurrent
  const quote = vi.fn(async (_minimums: { first: bigint; later: bigint }) => ({
    movable: 1n,
    stranded: 0n,
    waiting: 0n,
  }))
  const source = { state: async () => state, quote } as unknown as MetadataMigrationSource
  return { service: new MetadataMigrationService({ source, registered: {} } as never), quote }
}

// Metadata fee 5, ordinary deposit fee 2, and recurring sponsorship already active.
describe("the first batch a source must fund", () => {
  it("holds a live source to the metadata fee, even once the destination record is current", async () => {
    for (const current of [false, true]) {
      const f = service("live", current)
      await f.service.quote()
      expect(f.quote).toHaveBeenCalledWith({ first: 6n, later: 3n })
    }
  })

  it("holds a frozen source to the ordinary fee only once the destination record is current", async () => {
    let f = service("frozen", false)
    await f.service.quote()
    expect(f.quote).toHaveBeenCalledWith({ first: 6n, later: 3n })
    f = service("frozen", true)
    await f.service.quote()
    expect(f.quote).toHaveBeenCalledWith({ first: 3n, later: 3n })
  })

  it("holds every batch to the ordinary fee once the saved run's first refund has settled", async () => {
    const f = service("frozen", false)
    await f.service.quote({ firstBatchSettled: true })
    expect(f.quote).toHaveBeenCalledWith({ first: 3n, later: 3n })
  })

  it("is movable exactly when the quote moves something", async () => {
    const f = service("live", false)
    expect(await f.service.movable()).toBe(true)
    f.quote.mockResolvedValue({ movable: 0n, stranded: 4n, waiting: 0n })
    expect(await f.service.movable()).toBe(false)
  })
})

// Existing sponsorship and a current record: the run never subscribes, so observing and recovery
// are what import the first deposit.
describe("receiving the first batch", () => {
  const BOOT = `0x${"1".repeat(64)}`
  const plan = JSON.stringify({ fromBlock: "1", sourceBatch: "first" })

  function claiming() {
    chain.recordCurrent = true
    chain.imported = true
    const received = vi.fn(async (_id: string) => true)
    const source = {
      received,
      remainingComplete: async () => true,
      recoverRemaining: async () => {},
    } as unknown as MetadataMigrationSource
    const service = new MetadataMigrationService({
      source,
      registered: {},
      bootstrap: {},
      client: {},
      destination: {},
      wallet: {
        node: {
          getNodeInfo: async () => ({ l1ContractAddresses: {}, rollupVersion: 5 }),
          getTxReceipt: async () => ({}),
        },
      },
    } as never)
    vi.spyOn(service as never, "restore").mockResolvedValue({
      plan: JSON.parse(plan),
      sipa: "0xsipa",
      resolution: { messageSecret: {} },
    } as never)
    vi.spyOn(service as never, "attestation").mockResolvedValue({ message: undefined } as never)
    return { service, received }
  }

  it("hands the first batch to the balance from an observation", async () => {
    const f = claiming()

    await f.service.observe({ plan, bootstrapTx: undefined })
    expect(f.received).not.toHaveBeenCalled()
    const observed = await f.service.observe({ plan, bootstrapTx: BOOT })

    expect(observed.complete).toBe(true)
    expect(f.received).toHaveBeenCalledWith("first")
  })

  it("is not complete while the balance does not show the first deposit", async () => {
    const f = claiming()
    f.received.mockResolvedValue(false)

    expect((await f.service.observe({ plan, bootstrapTx: BOOT })).complete).toBe(false)
  })

  it("hands the first batch to the balance from recovery", async () => {
    const f = claiming()

    await f.service.recoverRemaining(plan, true)

    expect(f.received).toHaveBeenCalledWith("first")
  })

  it("hands nothing over while the first deposit is not imported", async () => {
    const f = claiming()
    chain.imported = false

    await f.service.observe({ plan, bootstrapTx: BOOT })

    expect(f.received).not.toHaveBeenCalled()
  })
})

describe("what the source holds", () => {
  const plan = JSON.stringify({ sourceBatch: "first" })

  async function held(record: { plan?: string; bootstrapTx?: string; phase?: string }) {
    let first: string | undefined
    const source = {
      holdings: vi.fn(async (sent?: () => Promise<string | undefined>) => {
        first = await sent?.()
        return 1n
      }),
    } as unknown as MetadataMigrationSource
    await new MetadataMigrationService({ source } as never).holdings(async () => record)
    return first
  }

  it("counts the first batch once its carrier is sent", async () => {
    expect(await held({ plan })).toBeUndefined()
    expect(await held({ plan, bootstrapTx: "0xboot", phase: "arriving" })).toBe("first")
  })

  // A run done before first batches were stamped has long had its deposit in the balance.
  it("never counts a done run's first batch", async () => {
    expect(await held({ plan, bootstrapTx: "0xboot", phase: "done" })).toBeUndefined()
  })
})
