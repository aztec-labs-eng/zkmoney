/**
 * How `ObsidionWallet` holds its anchor between advances: a send keeps a recent anchor that holds
 * the last payment (`anchorReusable`), a read that names a tx past the anchor advances first
 * (`syncPastTx`, `pastAnchor`), and a warm-up syncs a send's contracts at the current anchor
 * (`warmContractSyncs`).
 */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { describe, expect, it, vi } from "vitest"

import { ObsidionWallet, anchorReusable } from "../../src/obsidion/ObsidionWallet.js"

function header(block: number) {
  return { hash: async () => new Fr(block), globalVariables: { blockNumber: block } }
}

/**
 * A wallet whose session already advanced once, to block 100. Each later advance moves the anchor
 * to the tip the test sets. The node gives no block for a receipt until the test says so.
 */
async function anchoredWallet() {
  let tip = 100
  let anchor = 0
  const pxe = {
    sync: vi.fn(async () => {
      anchor = tip
    }),
    getSyncedBlockHeader: vi.fn(async () => header(anchor)),
    getPrivateEvents: vi.fn(async () => []),
  }
  const node = { getTxReceipt: vi.fn(async (): Promise<{ blockNumber?: number }> => ({})) }
  const wallet = new ObsidionWallet(pxe as never, node as never, "0xrollup")
  await wallet.advance()
  pxe.sync.mockClear()
  return { wallet, pxe, node, setTip: (block: number) => void (tip = block) }
}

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

describe("ObsidionWallet syncPastTx", () => {
  it("advances for a tx in a block past the anchor, and keeps the anchor for any other tx", async () => {
    const { wallet, pxe, node, setTip } = await anchoredWallet()
    setTip(102)
    node.getTxReceipt.mockResolvedValueOnce({ blockNumber: 100 })
    await wallet.syncPastTx({} as never)
    await wallet.syncPastTx({} as never)
    expect(pxe.sync).not.toHaveBeenCalled()
    node.getTxReceipt.mockResolvedValueOnce({ blockNumber: 102 })
    await wallet.syncPastTx({} as never)
    expect(pxe.sync).toHaveBeenCalledTimes(1)
  })

  it("advances when the node does not answer", async () => {
    const { wallet, pxe, node } = await anchoredWallet()
    node.getTxReceipt.mockRejectedValueOnce(new Error("node down"))
    await wallet.syncPastTx({} as never)
    expect(pxe.sync).toHaveBeenCalledTimes(1)
  })

  it("keeps the anchor a lease holds", async () => {
    const { wallet, pxe, node } = await anchoredWallet()
    node.getTxReceipt.mockResolvedValue({ blockNumber: 102 })
    await wallet.atAnchor(() => wallet.syncPastTx({} as never))
    expect(node.getTxReceipt).not.toHaveBeenCalled()
    expect(pxe.sync).not.toHaveBeenCalled()
  })

  it("says whether a tx sits in a block past the anchor, and says so when the node does not answer", async () => {
    const { wallet, node, setTip } = await anchoredWallet()
    setTip(102)
    node.getTxReceipt.mockResolvedValueOnce({ blockNumber: 102 })
    expect(await wallet.pastAnchor({} as never)).toBe(true)
    node.getTxReceipt.mockResolvedValueOnce({ blockNumber: 100 })
    expect(await wallet.pastAnchor({} as never)).toBe(false)
    expect(await wallet.pastAnchor({} as never)).toBe(false)
    node.getTxReceipt.mockRejectedValueOnce(new Error("node down"))
    expect(await wallet.pastAnchor({} as never)).toBe(true)
  })

  it("lets a read outside every lease advance past a tx while another lease is open", async () => {
    const { wallet, pxe, node, setTip } = await anchoredWallet()
    setTip(102)
    node.getTxReceipt.mockResolvedValue({ blockNumber: 102 })
    let entered!: () => void
    const open = new Promise<void>((r) => (entered = r))
    let release!: () => void
    const held = wallet.atAnchor(() => {
      entered()
      return new Promise<void>((r) => (release = r))
    })
    await open
    await wallet.syncPastTx({} as never)
    expect(pxe.sync).not.toHaveBeenCalled()
    const read = wallet.atAnchor(async () => 7n, { fresh: await wallet.pastAnchor({} as never) })
    await new Promise((r) => setTimeout(r, 0))
    expect(pxe.sync).not.toHaveBeenCalled()
    release()
    await held
    expect(await read).toEqual({ value: 7n, anchorBlock: 102 })
    expect(pxe.sync).toHaveBeenCalledTimes(1)
  })

  it("advances before an event read whose tx is in a block past the anchor", async () => {
    const { wallet, pxe, node, setTip } = await anchoredWallet()
    const filter = { contractAddress: {} as never, scopes: [] }
    setTip(102)
    await wallet.getPrivateEvents({} as never, filter)
    expect(node.getTxReceipt).not.toHaveBeenCalled()
    const txHash = { tx: "deposit" }
    node.getTxReceipt.mockResolvedValueOnce({ blockNumber: 102 })
    await wallet.getPrivateEvents({} as never, { ...filter, txHash: txHash as never })
    expect(node.getTxReceipt).toHaveBeenCalledWith(txHash)
    expect(pxe.sync).toHaveBeenCalledTimes(1)
  })
})

describe("ObsidionWallet warmContractSyncs", () => {
  /** A wallet whose PXE records each contract a warm-up syncs, with the scopes it syncs it for. */
  const warmingWallet = async () => {
    const made = await anchoredWallet()
    const synced: [string, string[]][] = []
    made.pxe.getPrivateEvents.mockImplementation((async (
      _sel: unknown,
      f: { contractAddress: Fr; scopes: Fr[] },
    ) => {
      synced.push([f.contractAddress.toString(), f.scopes.map(String)])
      return []
    }) as never)
    return { ...made, synced }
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
    const { wallet, pxe, synced } = await warmingWallet()
    await wallet.warmContractSyncs([target(1, 9), async () => undefined, target(2, 8, 9)])
    expect(synced).toEqual([entry(1, 9), entry(2, 8, 9)])
    expect(pxe.sync).not.toHaveBeenCalled()
  })

  it("goes on past a target it cannot resolve or sync", async () => {
    const { wallet, pxe, synced } = await warmingWallet()
    pxe.getPrivateEvents.mockRejectedValueOnce(new Error("node unreachable"))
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
    const { wallet, pxe, synced } = await warmingWallet()
    pxe.getPrivateEvents.mockRejectedValueOnce(new Error("node unreachable"))
    await wallet.warmContractSyncs([target(1, 9)])
    await wallet.warmContractSyncs([target(1, 9)])
    expect(synced).toEqual([entry(1, 9)])
  })

  it("runs once per anchor", async () => {
    const { wallet, synced, setTip } = await warmingWallet()
    await wallet.warmContractSyncs([target(1, 9)])
    await wallet.warmContractSyncs([target(1, 9)])
    expect(synced).toHaveLength(1)
    setTip(101)
    await wallet.advance()
    await wallet.warmContractSyncs([target(1, 9)])
    expect(synced).toHaveLength(2)
  })

  it("waits for the session's first advance", async () => {
    const pxe = {
      sync: vi.fn(async () => {}),
      getSyncedBlockHeader: vi.fn(async () => header(100)),
      getPrivateEvents: vi.fn(async () => []),
    }
    const wallet = new ObsidionWallet(pxe as never, {} as never, "0xrollup")
    await wallet.warmContractSyncs([target(1, 9)])
    expect(pxe.getPrivateEvents).not.toHaveBeenCalled()
    expect(pxe.sync).not.toHaveBeenCalled()
  })
})
