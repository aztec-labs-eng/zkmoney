/**
 * Anchor-pin tests for `ObsidionWallet`'s manual-sync discipline: while a snapshot reads, other
 * read-path entry points SKIP their per-operation `pxe.sync()` so no read adopts a newer anchor
 * block mid-snapshot.
 */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { createPace } from "@obsidion/core/cadence"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  ObsidionWallet,
  anchorReusable,
  type ObsidionWalletOptions,
} from "../../src/obsidion/ObsidionWallet.js"
import { BaseWallet } from "@aztec-labs/wallet-sdk/base-wallet"

function header(block: number) {
  return { hash: async () => new Fr(block), globalVariables: { blockNumber: block } }
}

function makeStubWallet(opts?: ObsidionWalletOptions) {
  const stubPxe = {
    sync: vi.fn(async () => {}),
    executeUtility: vi.fn(async () => ({})),
    getSyncedBlockHeader: vi.fn(async () => header(0)),
  }
  const wallet = new ObsidionWallet(stubPxe as never, {} as never, "0xrollup", opts)
  return { wallet, stubPxe }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe("ObsidionWallet anchor pin", () => {
  it("reads a projection alone on one sync", async () => {
    const { wallet, stubPxe } = makeStubWallet()
    stubPxe.getSyncedBlockHeader = vi.fn(async () => header(30))
    const events = vi.spyOn(BaseWallet.prototype, "getPrivateEvents")
    expect(await wallet.getSnapshot(async () => 9n)).toEqual({ value: 9n, anchorBlock: 30 })
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
    expect(events).not.toHaveBeenCalled()
  })

  it("a read entering mid-snapshot skips its sync, so the snapshot's anchor holds", async () => {
    const { wallet, stubPxe } = makeStubWallet()
    let block = 100
    stubPxe.sync = vi.fn(async () => {
      block++
    })
    stubPxe.getSyncedBlockHeader = vi.fn(async () => header(block))
    const snapshot = await wallet.getSnapshot(async () => {
      await wallet.executeUtility({} as never, {} as never)
      return 7n
    })
    expect(snapshot).toEqual({ value: 7n, anchorBlock: 101 })
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)

    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(2)
  })

  it("a snapshot asked for mid-snapshot syncs after the first one ends", async () => {
    const { wallet, stubPxe } = makeStubWallet()
    let block = 100
    stubPxe.sync = vi.fn(async () => {
      block++
    })
    stubPxe.getSyncedBlockHeader = vi.fn(async () => header(block))
    let second: Promise<{ value: bigint; anchorBlock: number }> | undefined
    const first = await wallet.getSnapshot(async () => {
      second = wallet.getSnapshot(async () => 8n)
      await new Promise((r) => setTimeout(r, 5))
      return 7n
    })
    expect(first).toEqual({ value: 7n, anchorBlock: 101 })
    expect(await second).toEqual({ value: 8n, anchorBlock: 102 })
    expect(stubPxe.sync).toHaveBeenCalledTimes(2)
  })

  it("a snapshot whose anchor moves mid-read reads again at the new one", async () => {
    const { wallet, stubPxe } = makeStubWallet()
    const anchors = [40, 41, 41, 41]
    stubPxe.getSyncedBlockHeader = vi.fn(async () => header(anchors.shift() ?? 41))
    const read = vi.fn(async () => 5n)
    expect(await wallet.getSnapshot(read)).toEqual({ value: 5n, anchorBlock: 41 })
    expect(read).toHaveBeenCalledTimes(2)
  })

  it("a snapshot whose anchor keeps moving gives up after three reads", async () => {
    const { wallet, stubPxe } = makeStubWallet()
    let block = 50
    stubPxe.getSyncedBlockHeader = vi.fn(async () => header(block++))
    const read = vi.fn(async () => 5n)
    await expect(wallet.getSnapshot(read)).rejects.toThrow("PXE anchor changed")
    expect(read).toHaveBeenCalledTimes(3)
  })

  it("a note read asked for mid-snapshot runs its forced sync after the snapshot ends", async () => {
    const { wallet, stubPxe } = makeStubWallet()
    let block = 100
    stubPxe.sync = vi.fn(async () => {
      block++
    })
    stubPxe.getSyncedBlockHeader = vi.fn(async () => header(block))
    // `PXE.debug.getNotes` syncs PXE whatever the wallet holds.
    const getNotes = vi.fn(async () => {
      block++
      return []
    })
    Object.assign(stubPxe, { debug: { getNotes } })
    let notes: Promise<unknown> | undefined
    const snapshot = await wallet.getSnapshot(async () => {
      notes = wallet.getNotes({} as never)
      await new Promise((r) => setTimeout(r, 5))
      return 7n
    })
    expect(snapshot).toEqual({ value: 7n, anchorBlock: 101 })
    expect(await notes).toEqual([])
    expect(block).toBe(102)
  })

  it("a failed snapshot frees the queue and the read syncs", async () => {
    const { wallet, stubPxe } = makeStubWallet()
    stubPxe.getSyncedBlockHeader = vi.fn(async () => header(10))
    const failed = wallet.getSnapshot(async () => {
      throw new Error("read failed")
    })
    const next = wallet.getSnapshot(async () => 8n)
    await expect(failed).rejects.toThrow("read failed")
    expect(await next).toEqual({ value: 8n, anchorBlock: 10 })
    stubPxe.sync.mockClear()
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
  })
  it("prepares inside the snapshot, so the preparation syncs nothing and the events read follows it", async () => {
    const { wallet, stubPxe } = makeStubWallet()
    const calls: string[] = []
    vi.spyOn(BaseWallet.prototype, "getPrivateEvents").mockImplementation(async () => {
      calls.push("events")
      return []
    })
    const snapshot = await wallet.getPrivateEventsSnapshot(
      {} as never,
      {} as never,
      async () => 3n,
      {
        prepare: async () => {
          await wallet.executeUtility({} as never, {} as never)
          calls.push("prepare")
        },
      },
    )
    expect(snapshot).toEqual({ events: [], projection: 3n, anchorBlock: 0 })
    expect(calls).toEqual(["prepare", "events"])
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
  })

  it("a failed preparation reads no events", async () => {
    const { wallet } = makeStubWallet()
    const events = vi.spyOn(BaseWallet.prototype, "getPrivateEvents")
    await expect(
      wallet.getPrivateEventsSnapshot({} as never, {} as never, async () => 3n, {
        prepare: () => Promise.reject(new Error("portal unreachable")),
      }),
    ).rejects.toThrow("portal unreachable")
    expect(events).not.toHaveBeenCalled()
  })
})

describe("ObsidionWallet early sync", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("serves reads at its anchor while it is fresh, then they sync again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { wallet, stubPxe } = makeStubWallet()
    wallet.syncAhead()
    await wallet.executeUtility({} as never, {} as never)
    await wallet.getSnapshot(async () => 1n)
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_001)
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(2)
  })

  it("a read that follows a wake syncs again, however fresh the early sync", async () => {
    const pace = createPace({ signalled: true })
    const { wallet, stubPxe } = makeStubWallet({ pace })
    wallet.syncAhead()
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
    pace.wake()
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(2)
  })

  it("a wake that comes while the early sync runs leaves each read its own sync", async () => {
    const pace = createPace({ signalled: true })
    const { wallet, stubPxe } = makeStubWallet({ pace })
    let land = () => {}
    stubPxe.sync.mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)))
    wallet.syncAhead()
    pace.wake()
    land()
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(2)
  })

  it("a failed early sync leaves each read its own sync", async () => {
    const { wallet, stubPxe } = makeStubWallet()
    stubPxe.sync.mockRejectedValueOnce(new Error("node unreachable"))
    wallet.syncAhead()
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(2)
  })
})

describe("anchorReusable", () => {
  const now = 1_000_000_000
  const anchor = (blockNumber: number, ageMs: number) => ({
    globalVariables: { blockNumber, timestamp: BigInt(Math.floor((now - ageMs) / 1000)) },
  })

  it("keeps a recent anchor that holds the last send's block", () => {
    expect(anchorReusable(anchor(20, 30_000), 20, now)).toBe(true)
    expect(anchorReusable(anchor(20, 30_000), 0, now)).toBe(true)
  })

  it("syncs when the anchor predates the last send's block", () => {
    expect(anchorReusable(anchor(19, 30_000), 20, now)).toBe(false)
  })

  it("syncs when the anchor is minutes old", () => {
    expect(anchorReusable(anchor(20, 10 * 60_000), 0, now)).toBe(false)
  })
})

describe("anchor step", () => {
  function steppedWallet(anchorBlock: number, opts?: ObsidionWalletOptions) {
    let tip = anchorBlock
    const stubPxe = {
      sync: vi.fn(async () => {}),
      executeUtility: vi.fn(async () => ({})),
      getSyncedBlockHeader: vi.fn(async () => header(anchorBlock)),
      getPrivateEvents: vi.fn(async () => []),
    }
    const node = {
      getBlockNumber: vi.fn(async () => tip),
      getTxReceipt: vi.fn(async (): Promise<{ blockNumber?: number }> => ({})),
    }
    const wallet = new ObsidionWallet(stubPxe as never, node as never, "0xrollup", opts)
    return { wallet, stubPxe, node, setTip: (block: number) => void (tip = block) }
  }

  it("moves the anchor only once the chain is five blocks ahead", async () => {
    const { wallet, stubPxe, setTip } = steppedWallet(100)
    setTip(104)
    await wallet.executeUtility({} as never, {} as never)
    await wallet.getSnapshot(async () => 1n)
    expect(stubPxe.sync).not.toHaveBeenCalled()
    setTip(105)
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
  })

  it("moves the anchor at once for a fresh snapshot or after a reorg below it", async () => {
    const { wallet, stubPxe, setTip } = steppedWallet(100)
    setTip(101)
    await wallet.getSnapshot(async () => 1n, { fresh: true })
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
    setTip(98)
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(2)
  })

  it("moves the anchor for an event read whose tx is in a block past it", async () => {
    const { wallet, stubPxe, node, setTip } = steppedWallet(100)
    setTip(102)
    const txHash = { tx: "deposit" }
    const readTx = () =>
      wallet.getPrivateEvents({} as never, {
        txHash: txHash as never,
        contractAddress: {} as never,
        scopes: [],
      })
    node.getTxReceipt.mockResolvedValueOnce({ blockNumber: 100 })
    await readTx()
    node.getTxReceipt.mockResolvedValueOnce({})
    await readTx()
    expect(stubPxe.sync).not.toHaveBeenCalled()
    node.getTxReceipt.mockResolvedValueOnce({ blockNumber: 102 })
    await readTx()
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
    expect(node.getTxReceipt).toHaveBeenCalledWith(txHash)
  })

  it("moves an anchor that has trailed the newest block for 30 seconds, however few blocks behind", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { wallet, stubPxe, setTip } = steppedWallet(100)
    setTip(101)
    vi.setSystemTime(Date.now() + 29_000)
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).not.toHaveBeenCalled()
    vi.setSystemTime(Date.now() + 1_000)
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
  })

  it("keeps an anchor at the newest block however long it stands", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { wallet, stubPxe } = steppedWallet(100)
    vi.setSystemTime(Date.now() + 10 * 60_000)
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).not.toHaveBeenCalled()
  })

  it("runs a read that failed behind the newest block once more, after a sync", async () => {
    const { wallet, stubPxe, setTip } = steppedWallet(100)
    setTip(101)
    stubPxe.executeUtility.mockRejectedValueOnce(new Error("No L1 to L2 message found"))
    await expect(wallet.executeUtility({} as never, {} as never)).resolves.toEqual({})
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
    expect(stubPxe.executeUtility).toHaveBeenCalledTimes(2)
  })

  it("reports a read that failed at the newest block without syncing", async () => {
    const { wallet, stubPxe } = steppedWallet(100)
    stubPxe.executeUtility.mockRejectedValueOnce(new Error("Not initialized"))
    await expect(wallet.executeUtility({} as never, {} as never)).rejects.toThrow("Not initialized")
    expect(stubPxe.sync).not.toHaveBeenCalled()
    expect(stubPxe.executeUtility).toHaveBeenCalledTimes(1)
  })

  it("serves a fresh snapshot at a fresh early sync's anchor", async () => {
    const { wallet, stubPxe, setTip } = steppedWallet(100)
    setTip(101)
    wallet.syncAhead()
    await wallet.getSnapshot(async () => 1n, { fresh: true })
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
  })

  it("moves a fresh early sync's anchor for a read whose tx is in a block past it", async () => {
    const { wallet, stubPxe, node, setTip } = steppedWallet(100)
    wallet.syncAhead()
    setTip(102)
    node.getTxReceipt.mockResolvedValueOnce({ blockNumber: 102 })
    await wallet.getPrivateEvents({} as never, {
      txHash: {} as never,
      contractAddress: {} as never,
      scopes: [],
    })
    expect(stubPxe.sync).toHaveBeenCalledTimes(2)
  })

  it("counts the 30 seconds an anchor trails from the early sync that moved it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const pace = createPace({ signalled: true })
    const { wallet, stubPxe, setTip } = steppedWallet(100, { pace })
    vi.setSystemTime(Date.now() + 29_000)
    wallet.syncAhead()
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
    pace.wake()
    setTip(101)
    vi.setSystemTime(Date.now() + 29_000)
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 1_000)
    await wallet.executeUtility({} as never, {} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(2)
  })

  it("syncs past a tx in a later block, and asks nothing when the anchor is the tip", async () => {
    const { wallet, stubPxe, node, setTip } = steppedWallet(100)
    await wallet.syncPastTx({} as never)
    expect(node.getTxReceipt).not.toHaveBeenCalled()
    setTip(101)
    node.getTxReceipt.mockResolvedValueOnce({ blockNumber: 101 })
    await wallet.syncPastTx({} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(1)
    node.getTxReceipt.mockRejectedValueOnce(new Error("node down"))
    await wallet.syncPastTx({} as never)
    expect(stubPxe.sync).toHaveBeenCalledTimes(2)
  })
})

describe("warmContractSyncs", () => {
  /** A wallet whose PXE records each contract a warm-up syncs, with the scopes it syncs it for. */
  const warmingWallet = () => {
    const { wallet, stubPxe } = makeStubWallet()
    const synced: [string, string[]][] = []
    const getPrivateEvents = vi.fn(
      async (_sel: unknown, f: { contractAddress: Fr; scopes: Fr[] }) => {
        synced.push([f.contractAddress.toString(), f.scopes.map(String)])
        return []
      },
    )
    Object.assign(stubPxe, { getPrivateEvents })
    return { wallet, stubPxe, synced, getPrivateEvents }
  }
  const target =
    (contract: number, ...scopes: number[]) =>
    async () =>
      ({ contractAddress: new Fr(contract), scopes: scopes.map((s) => new Fr(s)) } as never)
  const entry = (contract: number, ...scopes: number[]): [string, string[]] => [
    new Fr(contract).toString(),
    scopes.map((s) => new Fr(s).toString()),
  ]

  it("syncs each target for its scopes at the current anchor, in order, without moving it", async () => {
    const { wallet, stubPxe, synced } = warmingWallet()
    await wallet.warmContractSyncs([target(1, 9), async () => undefined, target(2, 8, 9)])
    expect(synced).toEqual([entry(1, 9), entry(2, 8, 9)])
    expect(stubPxe.sync).not.toHaveBeenCalled()
  })

  it("goes on past a target it cannot resolve or sync", async () => {
    const { wallet, synced, getPrivateEvents } = warmingWallet()
    getPrivateEvents.mockRejectedValueOnce(new Error("node unreachable"))
    await expect(
      wallet.warmContractSyncs([
        target(1, 9),
        () => Promise.reject(new Error("rail unreadable")),
        target(2, 9),
      ]),
    ).resolves.toBeUndefined()
    expect(synced).toEqual([entry(2, 9)])
  })

  it("warms the same anchor again after a sync fails, since the PXE dropped its sync cache", async () => {
    const { wallet, synced, getPrivateEvents } = warmingWallet()
    getPrivateEvents.mockRejectedValueOnce(new Error("node unreachable"))
    await wallet.warmContractSyncs([target(1, 9)])
    await wallet.warmContractSyncs([target(1, 9)])
    expect(synced).toEqual([entry(1, 9)])
  })

  it("runs once per anchor", async () => {
    const { wallet, stubPxe, synced } = warmingWallet()
    await wallet.warmContractSyncs([target(1, 9)])
    await wallet.warmContractSyncs([target(1, 9)])
    expect(synced).toHaveLength(1)
    stubPxe.getSyncedBlockHeader = vi.fn(async () => header(1))
    await wallet.warmContractSyncs([target(1, 9)])
    expect(synced).toHaveLength(2)
  })
})
