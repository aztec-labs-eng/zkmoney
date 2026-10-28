import { savingsRoute } from "@obsidion/front-core"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { sourceSavingsDeposits } from "../../../../src/features/migration/sourceSavingsDeposits"

type Reads = NonNullable<Parameters<typeof sourceSavingsDeposits>[1]>

const target = {
  portal: "sky-v5",
  rollupVersion: "5",
  plainWithdrawalExecutor: "executor",
} as never
const main = { portal: "dai-v5", rollupVersion: "5", plainWithdrawalExecutor: "executor" } as never
const other = { portal: "dai-v6", rollupVersion: "6" } as never
const move = {
  direction: "in",
  factory: "factory",
  nonce: "nonce",
  recipientCommitment: "commitment",
}
const descriptor = { messageKey: "deposit", amount: "40000000000000000000" }
const onUnverified = () => {}
const input = (chain: unknown) => ({
  chain: chain as never,
  tuple: target,
  sourceTuples: [main, target, other],
  publicClient: {} as never,
  masterSecret: {} as never,
  scanHead: 2000n,
  onUnverified,
})

let reads: {
  [K in keyof Reads]: ReturnType<typeof vi.fn<Reads[K]>>
}
beforeEach(() => {
  reads = {
    deploymentScanRange: vi.fn<Reads["deploymentScanRange"]>(async () => ({
      fromBlock: 112n,
      toBlock: 2000n,
    })),
    refundableSavingsDeposits: vi.fn<Reads["refundableSavingsDeposits"]>(
      async () => [descriptor] as never,
    ),
    createWithdrawEventSource: vi.fn<Reads["createWithdrawEventSource"]>(),
    readWithdrawalExecutor: vi.fn<Reads["readWithdrawalExecutor"]>(),
    portalDomain: vi.fn<Reads["portalDomain"]>(),
  }
})

describe("source Savings deposit recovery", () => {
  it("reads every source token's withdrawals through its generation without saved move records", async () => {
    const savingsMoves = vi.fn(async ({ tuple }) => (tuple === main ? [move] : []))
    await expect(
      sourceSavingsDeposits(
        input({ kind: "generation", session: { address: "v5-account", savingsMoves } }),
        reads,
      ),
    ).resolves.toEqual([descriptor])
    expect(savingsMoves.mock.calls.map(([o]) => o.tuple)).toEqual([main, target])
    expect(reads.refundableSavingsDeposits).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: "v5-account",
        moves: [move],
        portal: "sky-v5",
        fromBlock: 112n,
        head: 2000n,
        onUnverified,
      }),
    )
  })

  it("reads the current generation's verified withdrawal memos through its SDK", async () => {
    const list = vi.fn(async () => [{ sky: { ...move, route: savingsRoute("in") } }, {}])
    reads.createWithdrawEventSource.mockReturnValue({
      headBlock: async () => 913,
      listWithdrawals: list,
    } as never)
    await sourceSavingsDeposits(
      input({ kind: "pxe", wallet: {}, account: { getAddress: () => "account" } }),
      reads,
    )
    await reads.createWithdrawEventSource.mock.calls[0][0].readExecutor("plain-executor" as never)
    expect(reads.readWithdrawalExecutor).toHaveBeenCalledWith({}, "plain-executor", "plain")
    expect(list).toHaveBeenCalledWith(1, 914)
    expect(reads.refundableSavingsDeposits.mock.calls[0][0].moves).toEqual([move, move])
  })

  it("reads the Sky executor model for burns through a source feature's converting executor", async () => {
    reads.createWithdrawEventSource.mockReturnValue({
      headBlock: async () => 913,
      listWithdrawals: async () => [],
    } as never)
    const args = input({ kind: "pxe", wallet: {}, account: { getAddress: () => "account" } })
    args.sourceTuples = [
      {
        ...(main as object),
        features: [{ project: "sky", contracts: { skyWithdrawalExecutor: "sky-executor" } }],
      },
    ] as never
    await sourceSavingsDeposits(args, reads)
    await reads.createWithdrawEventSource.mock.calls[0][0].readExecutor("sky-executor" as never)
    expect(reads.readWithdrawalExecutor).toHaveBeenCalledWith({}, "sky-executor", "sky")
  })

  it("propagates source-event failures instead of reporting an empty deposit list", async () => {
    const unavailable = new Error("source unavailable")
    const savingsMoves = vi.fn(async () => {
      throw unavailable
    })
    await expect(
      sourceSavingsDeposits(
        input({ kind: "generation", session: { address: "account", savingsMoves } }),
        reads,
      ),
    ).rejects.toBe(unavailable)
    expect(reads.refundableSavingsDeposits).not.toHaveBeenCalled()
  })
})
