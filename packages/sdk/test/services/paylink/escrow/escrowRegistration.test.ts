import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { afterEach, describe, expect, it, vi } from "vitest"
import { computeSiloedPrivateInitializationNullifier } from "@aztec-labs/stdlib/hash"
import { TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import {
  escrowDepositMeta,
  escrowDepositTx,
  sharedNoteRead,
} from "../../../../src/services/paylink/escrow/escrowRegistration.js"
import {
  packPaylinkData,
  type RawPaylinkNote,
} from "../../../../src/services/paylink/escrow/paylinkNoteData.js"

const raw: RawPaylinkNote = {
  hash: new Fr(1n),
  sender_hash: Fr.ZERO,
  data: Fr.ZERO,
  refundable_until: Fr.ZERO,
  oidc_key_registry: AztecAddress.ZERO,
  vkey_hash: Fr.ZERO,
  token_address: AztecAddress.ZERO,
}

describe("sharedNoteRead", () => {
  afterEach(() => void vi.useRealTimers())

  it("runs one simulation per escrow, for overlapping reads and for the claim after the view", async () => {
    const wallet = {}
    let settle: (v: RawPaylinkNote) => void = () => {}
    const read = vi.fn(() => new Promise<RawPaylinkNote>((r) => (settle = r)))
    const first = sharedNoteRead(wallet, "0xescrow", read)
    const second = sharedNoteRead(wallet, "0xescrow", read)
    settle(raw)
    const [a, b] = await Promise.all([first, second])
    expect(a.hash).toEqual(raw.hash)
    expect(b.hash).toEqual(raw.hash)
    await expect(sharedNoteRead(wallet, "0xescrow", read)).resolves.toMatchObject({
      hash: raw.hash,
    })
    expect(read).toHaveBeenCalledOnce()
  })

  it("rebuilds the view on each read, so a stored note's window follows the clock", async () => {
    vi.useFakeTimers()
    const until = 2_000_000_000
    vi.setSystemTime(until * 1000 - 1000)
    const read = vi.fn(async () => ({ ...raw, data: packPaylinkData(1n, 0n, BigInt(until)) }))
    const wallet = {}
    await expect(sharedNoteRead(wallet, "0xescrow", read)).resolves.toMatchObject({
      isExpired: false,
    })
    vi.setSystemTime(until * 1000 + 1000)
    await expect(sharedNoteRead(wallet, "0xescrow", read)).resolves.toMatchObject({
      isExpired: true,
    })
    expect(read).toHaveBeenCalledOnce()
  })

  it("reads again after a failed read", async () => {
    const wallet = {}
    const read = vi
      .fn<() => Promise<RawPaylinkNote>>()
      .mockRejectedValueOnce(new Error("not synced yet"))
      .mockResolvedValueOnce(raw)
    await expect(sharedNoteRead(wallet, "0xescrow", read)).rejects.toThrow("not synced yet")
    await expect(sharedNoteRead(wallet, "0xescrow", read)).resolves.toMatchObject({
      hash: raw.hash,
    })
  })
})

describe("escrowDepositMeta", () => {
  it("reads until the transfer is visible, then keeps it", async () => {
    const wallet = {}
    const meta = { from: "0xcreator", meta: [], memo: "lunch" }
    const read = vi
      .fn<() => Promise<typeof meta | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(meta)
    await expect(escrowDepositMeta(wallet, "0xescrow", read)).resolves.toBeUndefined()
    await expect(escrowDepositMeta(wallet, "0xescrow", read)).resolves.toEqual(meta)
    await expect(escrowDepositMeta(wallet, "0xescrow", read)).resolves.toEqual(meta)
    expect(read).toHaveBeenCalledTimes(2)
  })
})

describe("escrowDepositTx", () => {
  const instance = { address: AztecAddress.fromBigIntUnsafe(42n), initializationHash: new Fr(7n) }
  const fundingTx = TxHash.fromBigInt(9n)

  /** A node whose chain holds the escrow's funding tx while `chain.funded` is true. */
  async function nodeFor(chain: { funded: boolean }) {
    const init = await computeSiloedPrivateInitializationNullifier(
      instance.address,
      instance.initializationHash,
    )
    return {
      findLeavesIndexes: async () => [chain.funded ? { data: 0n, l2BlockNumber: 7 } : undefined],
      getBlock: async () => ({ body: { txEffects: [{ nullifiers: [init], txHash: fundingTx }] } }),
      getTxReceipt: async () => ({
        status: chain.funded ? TxStatus.PROPOSED : TxStatus.PENDING,
      }),
    }
  }

  it("keeps the escrow's note while its funding tx stays in a block", async () => {
    const wallet = { node: await nodeFor({ funded: true }) } as never
    const read = vi.fn(async () => raw)
    await expect(escrowDepositTx(wallet, instance)).resolves.toMatchObject({ txHash: fundingTx })
    await sharedNoteRead(wallet, instance.address, read)
    await expect(escrowDepositTx(wallet, instance)).resolves.toMatchObject({ txHash: fundingTx })
    await sharedNoteRead(wallet, instance.address, read)
    expect(read).toHaveBeenCalledOnce()
  })

  it("drops the kept note and memo when a reorg takes the funding tx out of its block", async () => {
    const chain = { funded: true }
    const wallet = { node: await nodeFor(chain) } as never
    const read = vi.fn(async () => raw)
    const meta = vi.fn(async () => ({ from: "0xcreator", meta: [], memo: "lunch" }))
    await escrowDepositTx(wallet, instance)
    await sharedNoteRead(wallet, instance.address, read)
    await escrowDepositMeta(wallet, instance.address, meta)

    chain.funded = false
    await expect(escrowDepositTx(wallet, instance)).resolves.toBeUndefined()
    await sharedNoteRead(wallet, instance.address, read)
    await escrowDepositMeta(wallet, instance.address, meta)
    expect(read).toHaveBeenCalledTimes(2)
    expect(meta).toHaveBeenCalledTimes(2)
  })

  it("reads the note again on each call while the escrow has no funding tx", async () => {
    const chain = { funded: true }
    const wallet = { node: await nodeFor(chain) } as never
    const read = vi.fn(async () => raw)
    await escrowDepositTx(wallet, instance)
    await sharedNoteRead(wallet, instance.address, read)

    chain.funded = false
    for (let poll = 0; poll < 2; poll++) {
      await escrowDepositTx(wallet, instance)
      await sharedNoteRead(wallet, instance.address, read)
    }
    expect(read).toHaveBeenCalledTimes(3)
  })
})
