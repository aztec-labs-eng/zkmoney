/**
 * The anchor gate orders PXE syncs against the reads that hold the anchor. `ObsidionWallet` routes
 * every sync through it, so these tests drive the wallet over a stub PXE whose anchor block counts
 * its syncs.
 */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { describe, expect, it, vi } from "vitest"

import { AnchorGate } from "../../src/obsidion/anchorGate.js"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"

function makeWallet(opts: { synced?: boolean } = {}) {
  let block = opts.synced === false ? undefined : 100
  const pxe = {
    sync: vi.fn(async () => {
      block = (block ?? 0) + 1
    }),
    getSyncedBlockHeader: vi.fn(async () => {
      if (block === undefined) throw new Error("not-yet-synchronized PXE")
      return {
        hash: async () => new Fr(block!),
        globalVariables: { blockNumber: block, timestamp: BigInt(block! * 10) },
      }
    }),
    executeUtility: vi.fn(async () => ({})),
    debug: {
      // `PXE.debug.getNotes` syncs the PXE whatever the wallet holds.
      getNotes: vi.fn(async () => {
        block = (block ?? 0) + 1
        return []
      }),
    },
  }
  const wallet = new ObsidionWallet(pxe as never, {} as never, "0xrollup")
  return { wallet, pxe, block: () => block }
}

/** A wallet whose session already advanced once, as the web wallet's build does. */
async function advancedWallet() {
  const made = makeWallet()
  await made.wallet.advance()
  return made
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

describe("ObsidionWallet anchor", () => {
  it("passes block and time from the same synced header into a fresh read", async () => {
    const { wallet, pxe } = makeWallet()
    const observed = await wallet.atAnchor(async (anchor) => anchor, { fresh: true })
    expect(observed).toEqual({ value: { blockNumber: 101, timestamp: 1010n }, anchorBlock: 101 })
    expect(pxe.sync).toHaveBeenCalledTimes(1)
  })

  it("keeps a rejected read's error without evaluating unused anchor metadata", async () => {
    const { wallet, pxe } = makeWallet()
    const metadata = vi.fn(() => {
      throw new Error("unused header metadata")
    })
    pxe.getSyncedBlockHeader.mockResolvedValueOnce({
      get globalVariables() {
        return metadata()
      },
    } as never)
    const reason = new Error("simulation refused")
    const read = vi.fn(async () => {
      throw reason
    })
    await expect(wallet.atAnchor(read, { fresh: true })).rejects.toBe(reason)
    expect(read).toHaveBeenCalledTimes(1)
    expect(metadata).not.toHaveBeenCalled()
    expect(pxe.getSyncedBlockHeader).toHaveBeenCalledTimes(1)
  })

  it("a reloaded PXE's first read waits for the session's first advance, and later reads never sync", async () => {
    const reloaded = makeWallet()
    expect(await reloaded.wallet.atAnchor(async () => 7n)).toEqual({ value: 7n, anchorBlock: 101 })
    await reloaded.wallet.executeUtility({} as never, {} as never)
    expect(reloaded.pxe.sync).toHaveBeenCalledTimes(1)

    const booting = makeWallet()
    const early = booting.wallet.advance()
    expect(await booting.wallet.atAnchor(async () => 7n)).toEqual({ value: 7n, anchorBlock: 101 })
    await early
    expect(booting.pxe.sync).toHaveBeenCalledTimes(1)
  })

  it("the first read on a fresh PXE advances once, and concurrent reads share it", async () => {
    const { wallet, pxe } = makeWallet({ synced: false })
    await Promise.all([
      wallet.executeUtility({} as never, {} as never),
      wallet.atAnchor(async () => 1n),
    ])
    expect(pxe.sync).toHaveBeenCalledTimes(1)
  })

  it("a failed first anchor lets the next read try again", async () => {
    const { wallet, pxe } = makeWallet({ synced: false })
    pxe.sync.mockRejectedValueOnce(new Error("node unreachable"))
    await expect(wallet.executeUtility({} as never, {} as never)).rejects.toThrow("unreachable")
    await wallet.executeUtility({} as never, {} as never)
    expect(pxe.sync).toHaveBeenCalledTimes(2)
  })

  it("a fresh lease reads at the block its advance reached", async () => {
    const { wallet } = makeWallet()
    expect(await wallet.atAnchor(async () => 7n, { fresh: true })).toEqual({
      value: 7n,
      anchorBlock: 101,
    })
  })

  it("an advance asked for during a lease waits for it, so the lease's anchor holds", async () => {
    const { wallet, block } = await advancedWallet()
    const entered = deferred()
    const held = deferred()
    const lease = wallet.atAnchor(async () => {
      entered.resolve()
      await held.promise
      return block()
    })
    await entered.promise
    const advanced = wallet.advance()
    await new Promise((r) => setTimeout(r, 0))
    expect(block()).toBe(101)
    held.resolve()
    expect(await lease).toEqual({ value: 101, anchorBlock: 101 })
    await advanced
    expect(block()).toBe(102)
  })

  it("a note read waits for open leases, and a later lease waits for the note read", async () => {
    const { wallet, block } = await advancedWallet()
    const entered = deferred()
    const held = deferred()
    const first = wallet.atAnchor(async () => {
      entered.resolve()
      await held.promise
      return block()
    })
    await entered.promise
    const notes = wallet.getNotes({} as never)
    const second = wallet.atAnchor(async () => block())
    held.resolve()
    expect((await first).value).toBe(101)
    await notes
    expect((await second).value).toBe(102)
  })
})

describe("AnchorGate", () => {
  it("advances asked for before one starts share it", async () => {
    const gate = new AnchorGate()
    const held = deferred()
    const lease = gate.lease(() => held.promise)
    const sync = vi.fn(async () => {})
    const both = Promise.all([gate.advance(sync), gate.advance(sync)])
    held.resolve()
    await Promise.all([lease, both])
    expect(sync).toHaveBeenCalledTimes(1)
  })

  it("an advance asked for while one runs runs again after it", async () => {
    const gate = new AnchorGate()
    const running = deferred()
    const order: string[] = []
    const first = gate.advance(async () => {
      await running.promise
      order.push("first")
    })
    await Promise.resolve()
    await Promise.resolve()
    const second = gate.advance(async () => void order.push("second"))
    running.resolve()
    await Promise.all([first, second])
    expect(order).toEqual(["first", "second"])
  })

  it("a failed job frees the gate for the next lease", async () => {
    const gate = new AnchorGate()
    await expect(gate.exclusive(() => Promise.reject(new Error("sync failed")))).rejects.toThrow(
      "sync failed",
    )
    expect(await gate.lease(async () => 3)).toBe(3)
  })
})
