import { describe, expect, it, vi } from "vitest"
import { isReclaimSent, reclaimViaSipa } from "@/migration/reclaimViaSipa"

describe("isReclaimSent (U5/KTD4)", () => {
  it("is false while the stealth EOA still holds the exited token (not yet sent)", async () => {
    expect(await isReclaimSent({ reclaimAlreadySent: async () => false })).toBe(false)
  })

  it("is true once the stealth EOA has been emptied (transfer fired)", async () => {
    expect(await isReclaimSent({ reclaimAlreadySent: async () => true })).toBe(true)
  })
})

describe("reclaimViaSipa (U5)", () => {
  const okDeps = (over = {}) => ({
    resolveOwnSipaAddress: vi.fn(async () => "0xSIPA"),
    reclaimAlreadySent: async () => false,
    seedDepositRecord: vi.fn(async () => {}),
    transferFromStealthEoa: vi.fn(async () => "0xhash"),
    ...over,
  })

  it("resolves, transfers, THEN seeds — funds move before any store record exists", async () => {
    const calls: string[] = []
    const deps = okDeps({
      resolveOwnSipaAddress: async () => {
        calls.push("resolve")
        return "0xSIPA"
      },
      transferFromStealthEoa: async () => {
        calls.push("transfer")
        return "0xhash"
      },
      seedDepositRecord: async () => void calls.push("seed"),
    })
    const out = await reclaimViaSipa(deps, "500")
    expect(calls).toEqual(["resolve", "transfer", "seed"])
    expect(out).toEqual({ sipaAddress: "0xSIPA", txHash: "0xhash" })
  })

  it("never seeds a record when the transfer fails (no poison of the reconcile)", async () => {
    const seedDepositRecord = vi.fn(async () => {})
    const deps = okDeps({
      seedDepositRecord,
      transferFromStealthEoa: async () => {
        throw new Error("execution reverted")
      },
    })
    await expect(reclaimViaSipa(deps, "500")).rejects.toThrow(/reverted/)
    expect(seedDepositRecord).not.toHaveBeenCalled()
  })

  it("a failed seed is non-fatal — the transfer already moved the money", async () => {
    const deps = okDeps({
      seedDepositRecord: async () => {
        throw new Error("store write failed")
      },
    })
    const out = await reclaimViaSipa(deps, "500")
    expect(out.txHash).toBe("0xhash")
  })

  it("transfers to the freshly resolved single-use address", async () => {
    const transferFromStealthEoa = vi.fn(async () => "0xhash")
    const deps = okDeps({ resolveOwnSipaAddress: async () => "0xFRESH", transferFromStealthEoa })
    await reclaimViaSipa(deps, "500")
    expect(transferFromStealthEoa).toHaveBeenCalledWith("0xFRESH", "500")
  })
})
