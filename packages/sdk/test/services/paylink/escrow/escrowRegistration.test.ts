import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  escrowDepositMeta,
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
