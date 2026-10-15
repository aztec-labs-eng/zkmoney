import { describe, expect, it, vi } from "vitest"
import { TxExecutionResult } from "@aztec-labs/stdlib/tx"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { MigrationFundingBatch } from "@obsidion/core/types"

const SIPA = "0x00000000000000000000000000000000000000aa"
vi.mock("../../src/services/migrationDeposit.js", () => ({
  migrationSipaCoordinates: () => ({ day: 3, nonce: 4 }),
  resolveMigrationDeposit: async () => ({ sipaAddress: SIPA, resolution: {} }),
  migrationDepositCalls: async () => [],
  receiveMigrationSweeps: async () => false,
}))
vi.mock("../../src/services/sipaIntents.js", () => ({
  readDepositSIPAImplementation: async () => SIPA,
}))
vi.mock("../../src/services/metadataMigration.js", () => ({ readQuotedDepositFee: async () => 1n }))
vi.mock("../../src/feePaymentMethod/claimSponsoredCall.js", () => ({
  buildClaimSponsorPayload: async () => ({}),
}))
vi.mock("../../src/feePaymentMethod/claimFpcBatchGas.js", () => ({
  claimFpcSponsoredFee: () => ({}),
}))

import {
  LiveMetadataMigrationSource,
  type LiveMetadataMigrationSourceOptions,
} from "../../src/services/LiveMetadataMigrationSource.js"

function fixture() {
  const recipient = "0x0000000000000000000000000000000000000001" as const
  const txHash = `0x${"11".repeat(32)}`
  const account = { getAddress: () => AztecAddress.ZERO }
  let stored: MigrationFundingBatch
  const batches = {
    get: vi.fn(
      async (_id?: string): Promise<MigrationFundingBatch | undefined> =>
        JSON.parse(JSON.stringify(stored)),
    ),
    set: vi.fn(async (_id: string, next: MigrationFundingBatch) => {
      stored = JSON.parse(JSON.stringify(next))
    }),
  }
  const withdraw = vi.fn(async (_recipient, _amount, _sponsor, options) => {
    await options.onTxHash(txHash)
    expect(stored.burnTx).toBe(txHash)
    throw new Error("RPC response lost")
  })
  const receipt = vi.fn(async () => ({
    executionResult: undefined as TxExecutionResult | undefined,
  }))
  // The source portal's funding cut; the exit fee is the relayer tip plus this.
  const cut = vi.fn(async () => 5n)
  const readContract = vi.fn(async ({ functionName }: { functionName: string }) =>
    functionName === "FPC_FUNDING_CUT" ? cut() : false,
  )
  const balance = vi.fn(async () => 0n)
  const sendTx = vi.fn()
  const options = {
    client: { readContract, getBlockNumber: async () => 7n },
    wallet: { node: { getTxReceipt: receipt }, sendTx },
    account,
    source: {
      tuple: { portal: recipient },
      tokenService: {
        tokenAddress: AztecAddress.ZERO,
        exitToL1PrivateSponsored: withdraw,
        getBalance: balance,
      },
    },
    destination: { portal: recipient, factory: recipient, rollupVersion: 5n },
    registered: { user: AztecAddress.ZERO },
    batches,
    sourceSponsor: async () => ({}),
  } as unknown as LiveMetadataMigrationSourceOptions
  const make = () => {
    const source = new LiveMetadataMigrationSource(options)
    vi.spyOn(source, "state").mockResolvedValue("live")
    return source
  }
  const source = make()
  stored = {
    binding: source.identity,
    recipient,
    amount: String(20n * WITHDRAW_RELAYER_TIP),
    exitFee: String(WITHDRAW_RELAYER_TIP + 5n),
    fromBlock: "1",
  }
  return { source, make, recipient, txHash, withdraw, receipt, cut, batches, balance, sendTx }
}

describe("live migration withdrawal durability", () => {
  it("does not burn again after restart when the submission response was lost", async () => {
    const f = fixture()
    await expect(f.source.fund("first", f.recipient)).rejects.toThrow("RPC response lost")
    await expect(f.make().fund("first", f.recipient)).rejects.toThrow("awaiting confirmation")
    f.receipt.mockResolvedValue({ executionResult: TxExecutionResult.SUCCESS })
    await f.make().fund("first", f.recipient)
    expect(f.withdraw).toHaveBeenCalledTimes(1)
  })

  it("fails before submission when saving the burn hash fails", async () => {
    const f = fixture()
    const sent = vi.fn()
    f.batches.set.mockRejectedValue(new Error("storage unavailable"))
    f.withdraw.mockImplementation(async (_recipient, _amount, _sponsor, options) => {
      await options.onTxHash(f.txHash)
      sent()
      throw new Error("unreachable")
    })
    await expect(f.source.fund("first", f.recipient)).rejects.toThrow("storage unavailable")
    expect(sent).not.toHaveBeenCalled()
  })

  it("refuses a changed recipient or a source exit fee above the prepared one", async () => {
    const f = fixture()
    await expect(
      f.source.fund("first", "0x0000000000000000000000000000000000000002"),
    ).rejects.toThrow("does not match")
    f.cut.mockResolvedValue(6n)
    await expect(f.source.fund("first", f.recipient)).rejects.toThrow("exit fee increased")
    expect(f.withdraw).not.toHaveBeenCalled()
  })

  it("resumes a later batch without repeating a completed withdrawal", async () => {
    const f = fixture()
    const first = { ...(await f.batches.get())!, received: true }
    const later = { ...first, received: false, burnTx: f.txHash }
    f.batches.get.mockImplementation(async (id?: string) =>
      id === "remaining" ? first : id === "remaining-1" ? later : undefined,
    )
    expect(await f.source.remainingComplete()).toBe(false)
    f.receipt.mockResolvedValue({ executionResult: TxExecutionResult.SUCCESS })
    await f.source.fund("remaining-1", f.recipient)
    expect(f.withdraw).not.toHaveBeenCalled()
    later.received = true
    vi.mocked(f.source.state).mockResolvedValue("empty")
    expect(await f.source.remainingComplete()).toBe(true)
  })

  it("starts the next batch from the balance left after a received one", async () => {
    const f = fixture()
    const first = { ...(await f.batches.get())!, received: true, broadcastTx: f.txHash }
    const saved = new Map<string, MigrationFundingBatch>([["remaining", first]])
    f.batches.get.mockImplementation(async (id?: string) => saved.get(id!))
    f.batches.set.mockImplementation(async (id: string, next: MigrationFundingBatch) => {
      saved.set(id, JSON.parse(JSON.stringify(next)))
    })
    const left = 10n * WITHDRAW_RELAYER_TIP
    f.balance.mockResolvedValue(left)
    const broadcast = `0x${"22".repeat(32)}`
    f.sendTx.mockImplementation(async (_payload, options) => options.onTxHash(broadcast))
    await f.source.recoverRemaining()
    expect(saved.get("remaining")).toEqual(first)
    expect(saved.get("remaining-1")).toMatchObject({
      recipient: SIPA,
      amount: String(left),
      exitFee: String(WITHDRAW_RELAYER_TIP + 5n),
      fromBlock: "7",
      day: 3,
      nonce: 4,
      broadcastTx: broadcast,
    })
    // The burn waits for the broadcast to be included.
    expect(f.withdraw).not.toHaveBeenCalled()
  })
})
