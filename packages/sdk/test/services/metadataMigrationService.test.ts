import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"

const chain = vi.hoisted(() => ({
  recordCurrent: false,
  uses: 1,
  /** A subscription note whose allowance may be spent; defaults to having uses left. */
  subscribed: undefined as boolean | undefined,
  ordinary: vi.fn(async (..._args: unknown[]) => 2n),
  result: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
}))
vi.mock("../../src/services/metadataMigration.js", async (original) => ({
  ...(await original<typeof import("../../src/services/metadataMigration.js")>()),
  readOrdinaryDepositFee: chain.ordinary,
  readMetadataDestinationState: async () => (chain.recordCurrent ? "0xcurrent" : "0xstale"),
  restoreRecordUpdate: async (raw: string) => JSON.parse(raw),
}))
vi.mock("@oxide/l1-contracts", async (original) => ({
  ...(await original<typeof import("@oxide/l1-contracts")>()),
  userRecordStateHash: () => "0xcurrent",
  encodeUserRecordMetadata: () => "0xrecord",
  readNameOf: async () => `0x${"09".repeat(32)}`,
  getBootstrapOwner: async () => "0x00000000000000000000000000000000000000b2",
}))
vi.mock("@oxide/oxide-client/record_update.js", async (original) => ({
  ...(await original<typeof import("@oxide/oxide-client/record_update.js")>()),
  readRecordUpdateResult: chain.result,
}))
vi.mock("../../src/services/claimSponsor.js", () => ({
  claimFpcSubscriptionUses: async () => chain.uses,
  hasClaimFpcSubscription: async () => chain.subscribed ?? chain.uses > 0,
}))
vi.mock("../../src/services/migrationDeposit.js", async (original) => ({
  ...(await original<typeof import("../../src/services/migrationDeposit.js")>()),
  resolveMigrationDeposit: async () => ({}),
  migrationDepositCalls: async () => [],
}))
vi.mock("../../src/feePaymentMethod/claimFpcBatchGas.js", () => ({
  claimFpcSponsoredFee: () => ({}),
}))
vi.mock("../../src/feePaymentMethod/claimSponsoredCall.js", async (original) => ({
  ...(await original<typeof import("../../src/feePaymentMethod/claimSponsoredCall.js")>()),
  buildClaimSponsorPayload: async () => ({}),
}))
vi.mock("../../src/services/registrationMessage.js", () => ({
  registrationInbox: () => ({}),
  findRegistrationMessage: async () => ({ status: "ready", leafIndex: 0 }),
}))
vi.mock("../../src/services/migrationBootstrap.js", () => ({
  prepareMigrationBootstrap: vi.fn(),
  claimFpcIdentitySubscribed: async () => true,
}))

import { MigrationHaltedError } from "../../src/services/metadataMigration.js"
import {
  MetadataMigrationService,
  type MetadataMigrationSource,
} from "../../src/services/MetadataMigrationService.js"

beforeEach(() => {
  chain.recordCurrent = false
  chain.uses = 1
  chain.subscribed = undefined
  chain.result.mockReset()
})

function service(recordCurrent: boolean, otherAsset = false) {
  chain.recordCurrent = recordCurrent
  const quote = vi.fn(
    async (_minimums: { first: bigint; later: bigint }): Promise<object> => ({
      movable: 1n,
      stranded: 0n,
      waiting: 0n,
    }),
  )
  const source = { state: async () => "frozen", quote } as unknown as MetadataMigrationSource
  const destination = { token: "0x0000000000000000000000000000000000000001" }
  const depositDestination = otherAsset
    ? { token: "0x0000000000000000000000000000000000000002" }
    : undefined
  return {
    service: new MetadataMigrationService({
      source,
      registered: {},
      destination,
      depositDestination,
    } as never),
    quote,
    depositDestination,
  }
}

// Ordinary deposit fee 2, and recurring sponsorship already active.
describe("the minimum each batch must net", () => {
  it("holds every batch to the ordinary deposit fee, whether or not the record is current", async () => {
    for (const current of [false, true]) {
      const f = service(current)
      await f.service.quote()
      expect(f.quote).toHaveBeenCalledWith({ first: 3n, later: 3n })
    }
  })

  it("counts the record update as one approval until the saved run's update settled", async () => {
    const f = service(false)
    f.quote.mockResolvedValue({ movable: 30n, stranded: 0n, waiting: 0n, batches: 2 })
    expect(await f.service.quote()).toMatchObject({ approvals: 3 })
    expect(await f.service.quote({ registrationSettled: true })).toMatchObject({ approvals: 2 })
    chain.recordCurrent = true
    expect(await f.service.quote()).toMatchObject({ approvals: 2 })
  })

  it("is movable exactly when the quote moves something", async () => {
    const f = service(false)
    expect(await f.service.movable()).toBe(true)
    f.quote.mockResolvedValue({ movable: 0n, stranded: 4n, waiting: 0n })
    expect(await f.service.movable()).toBe(false)
  })
})

describe("a Savings source beside the fee-token bridge", () => {
  it("waits for registration before moving Savings", async () => {
    const f = service(false, true)
    const result = await f.service.quote()
    expect(result).toMatchObject({ movable: 0n, waiting: 1n, batches: 0, approvals: 0 })
    expect(f.quote).toHaveBeenCalledWith({ first: 3n, later: 3n })
  })

  it("quotes ordinary deposits of Savings once registration and recurring sponsorship are current", async () => {
    const f = service(true, true)
    const result = await f.service.quote()
    expect(result.movable).toBe(1n)
    expect(f.quote).toHaveBeenCalledWith({ first: 3n, later: 3n })
    expect(chain.ordinary).toHaveBeenLastCalledWith(undefined, f.depositDestination)
  })
})

it("quotes the Savings approvals beside a queued registration update", async () => {
  const f = service(false, true)
  const quote = await f.service.quote({ registrationPrepared: true })
  expect(quote.movable).toBe(1n)
  expect(f.quote).toHaveBeenCalledWith({ first: 3n, later: 3n })
})

it("quotes a DAI-bound follower at ordinary fees with no record update approval", async () => {
  const f = service(false)
  f.quote.mockResolvedValue({
    movable: 30n,
    stranded: 0n,
    waiting: 0n,
    batches: 2,
  })
  const quote = await f.service.quote({ registrationPrepared: true })
  expect(f.quote).toHaveBeenCalledWith({ first: 3n, later: 3n })
  expect(quote).toMatchObject({ approvals: 2 })
})

describe("a saved plan", () => {
  const fpc = AztecAddress.fromBigIntUnsafe(14n)
  const bootstrapTx = `0x${"0b".repeat(32)}`
  const update = { userOpHash: "0xop" }
  const ran = { txHash: "0x01", notification: { key: "0x02", index: 0n } }

  function observing() {
    const source = {
      identity: "frozen-source",
      state: async () => "frozen",
      remainingSent: async () => false,
      remainingComplete: async () => true,
      recoverRemaining: vi.fn(async () => {}),
    }
    const client = {}
    const service = new MetadataMigrationService({
      source,
      client,
      owner: "0x00000000000000000000000000000000000000a1",
      record: {},
      destination: {
        token: "0x00000000000000000000000000000000000000b0",
        nameRegistry: "0x00000000000000000000000000000000000000a2",
        namePortal: "0x00000000000000000000000000000000000000a3",
        chainId: 1n,
        rollupVersion: 7n,
      },
      bootstrap: { fpcAddress: fpc, user: fpc, railId: 0 },
      registered: { fpcAddress: fpc, user: fpc, railId: 1 },
      wallet: {
        simulateTx: async () => {
          throw new Error("allowance exhausted")
        },
        node: {
          getNodeInfo: async () => ({
            rollupVersion: 7,
            l1ContractAddresses: { inboxAddress: "0x00000000000000000000000000000000000000c1" },
          }),
          getTxReceipt: async () => ({
            status: TxStatus.PROPOSED,
            executionResult: TxExecutionResult.SUCCESS,
          }),
        },
      },
    } as never)
    const plan = async () =>
      JSON.stringify({
        binding: await service.binding(),
        day: 1,
        nonce: 2,
        fromBlock: "100",
        sourceState: "frozen",
        recordUpdate: JSON.stringify({ update }),
      })
    const observe = async (published = true) =>
      service.observe({ plan: await plan(), ...(published ? { bootstrapTx } : {}) })
    return { service, source, client, plan, observe }
  }

  describe("observed before recurring sponsorship", () => {
    beforeEach(() => {
      chain.uses = 0
    })

    it.each([
      ["failed", { status: "failed", txHash: "0x01", revertReason: "0x" }, "failed on Ethereum"],
      ["lost its nonce to another operation", { status: "not-run", nonceUsed: true }, "changed"],
      [
        "ran, but its record was overwritten",
        { status: "succeeded", ...ran, recordHeld: false },
        "changed",
      ],
    ])("halts on an update that %s", async (_, result, message) => {
      chain.result.mockResolvedValue(result)
      const observed = observing().observe()
      await expect(observed).rejects.toBeInstanceOf(MigrationHaltedError)
      await expect(observed).rejects.toMatchObject({ halt: "reverted" })
      await expect(observed).rejects.toThrow(message)
    })

    it("reads again when the update lands between the reader's log and nonce reads", async () => {
      chain.result
        .mockResolvedValueOnce({ status: "not-run", nonceUsed: true })
        .mockResolvedValueOnce({ status: "succeeded", ...ran, recordHeld: true })
      expect(await observing().observe()).toMatchObject({ metadataSettled: true })
      expect(chain.result).toHaveBeenCalledTimes(2)
    })

    it("waits on an update not yet run whose nonce is unused", async () => {
      chain.result.mockResolvedValue({ status: "not-run", nonceUsed: false })
      const f = observing()
      expect(await f.observe()).toMatchObject({
        bootstrapStatus: "included",
        metadataSettled: false,
        messagesReady: false,
        recurringSponsorship: false,
        complete: false,
      })
      expect(chain.result).toHaveBeenCalledWith(f.client, update, { fromBlock: 100n })
    })

    it("settles an update that ran and whose record holds", async () => {
      chain.result.mockResolvedValue({ status: "succeeded", ...ran, recordHeld: true })
      expect(await observing().observe()).toMatchObject({
        metadataSettled: true,
        messagesReady: true,
        complete: false,
      })
    })

    it("reads only the record before publication", async () => {
      expect(await observing().observe(false)).toMatchObject({ metadataSettled: false })
      chain.recordCurrent = true
      expect(await observing().observe(false)).toMatchObject({ metadataSettled: true })
      expect(chain.result).not.toHaveBeenCalled()
    })
  })

  describe("observed after recurring sponsorship", () => {
    it("stays settled while the subscription's allowance is spent", async () => {
      chain.uses = 0
      chain.subscribed = true
      chain.result.mockResolvedValue({ status: "succeeded", ...ran, recordHeld: false })
      expect(await observing().observe()).toMatchObject({
        metadataSettled: true,
        recurringSponsorship: false,
      })
    })

    it("stays settled once the update ran, even when its record no longer holds", async () => {
      chain.result.mockResolvedValue({ status: "succeeded", ...ran, recordHeld: false })
      expect(await observing().observe()).toMatchObject({
        metadataSettled: true,
        recurringSponsorship: true,
        complete: true,
      })
    })

    it("settles on a current record whatever the update shows", async () => {
      chain.recordCurrent = true
      chain.result.mockResolvedValue({ status: "failed", txHash: "0x01", revertReason: "0x" })
      expect(await observing().observe()).toMatchObject({ metadataSettled: true })
    })
  })

  it("recovers the planned batches only with recurring sponsorship", async () => {
    const f = observing()
    const signal = new AbortController().signal
    chain.uses = 0
    await expect(f.service.recoverRemaining(await f.plan(), signal)).rejects.toThrow(
      "Recurring sponsorship is not available",
    )
    expect(f.source.recoverRemaining).not.toHaveBeenCalled()
    chain.uses = 1
    await f.service.recoverRemaining(await f.plan(), signal)
    expect(f.source.recoverRemaining).toHaveBeenCalledWith(signal)
  })
})
