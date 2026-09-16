import { describe, expect, it, vi } from "vitest"
import { OxideTokenContract } from "@obsidion/contracts"
import { createWalletSyncSource } from "../../src/services/transferEventSource.js"

const TOKEN = "0x" + "11".repeat(31) + "01"
const ME = "0x" + "22".repeat(31) + "02"

/**
 * A wallet whose snapshot hands the projection a reader, like `ObsidionWallet` does. The wallet's
 * own `getPrivateEvents` re-syncs PXE, so the source must never call it inside a snapshot.
 */
function fakeWallet(burns: unknown[]) {
  // The source asks the reader for one kind only, the burns.
  const readEvents = vi.fn(async (_def: unknown, _filter: unknown) => burns)
  const wallet = {
    getPrivateEventsSnapshot: vi.fn(
      async (
        _def: unknown,
        _filter: unknown,
        project: (r: typeof readEvents) => Promise<unknown>,
      ) => ({
        events: [],
        projection: await project(readEvents),
        anchorBlock: 100,
        anchorBlockHash: "0xh100",
      }),
    ),
    getPrivateEvents: vi.fn(async () => []),
    node: { getBlockData: vi.fn(async () => ({ header: { hash: async () => "0xh90" } })) },
  }
  return { wallet, readEvents }
}

const burnEvent = {
  event: { from: ME, l1_recipient: "0x" + "cc".repeat(20), amount: 50n, meta: [] },
  metadata: { txHash: { toString: () => "0xburn" }, l2BlockNumber: 105n },
}

describe("createWalletSyncSource", () => {
  it("reads the burns through the snapshot's reader, never through the re-syncing wallet read", async () => {
    const { wallet, readEvents } = fakeWallet([burnEvent])
    const source = createWalletSyncSource({
      wallet: wallet as never,
      tokenAddress: TOKEN,
      accountAddress: ME,
      readBalance: async () => 20n,
    })

    const snapshot = await source.readSnapshot(1, 200)

    expect(snapshot).toMatchObject({
      balance: 20n,
      anchorBlock: 100,
      anchorBlockHash: "0xh100",
      withdrawals: [{ txHash: "0xburn", blockNumber: 105, amount: 50n }],
    })
    expect(wallet.getPrivateEventsSnapshot).toHaveBeenCalledTimes(1)
    expect(wallet.getPrivateEvents).not.toHaveBeenCalled()
    expect(readEvents).toHaveBeenCalledTimes(1)
    expect(readEvents.mock.calls[0]![0]).toEqual(OxideTokenContract.events.Withdraw)
    expect(readEvents.mock.calls[0]![1]).toMatchObject({ fromBlock: 1, toBlock: 200 })
  })

  it("resolves the canonical hash of a block from the node, undefined when it is gone", async () => {
    const { wallet } = fakeWallet([])
    const source = createWalletSyncSource({
      wallet: wallet as never,
      tokenAddress: TOKEN,
      accountAddress: ME,
      readBalance: async () => 0n,
    })
    expect(await source.blockHash(90)).toBe("0xh90")
    wallet.node.getBlockData.mockResolvedValueOnce(undefined as never)
    expect(await source.blockHash(91)).toBeUndefined()
    wallet.node.getBlockData.mockRejectedValueOnce(new Error("pruned"))
    expect(await source.blockHash(92)).toBeUndefined()
  })
})
