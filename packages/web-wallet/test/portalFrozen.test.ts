import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../src/config/oxideTuple", () => ({ l1PublicClient: vi.fn() }))
vi.mock("../src/features/token/oxideToken", () => ({ portalContract: vi.fn() }))

const { walletFrozenTuples, watchWalletFrozen } = await import(
  "../src/features/withdraw/portalFrozen"
)

const main = { portal: "0xa" } as never
const savings = { portal: "0xb" } as never
const notMigrated = async () => false

describe("watchWalletFrozen", () => {
  afterEach(() => vi.useRealTimers())

  it("freezes a cached page at boot once the portal reads frozen and the account has not migrated", async () => {
    const stop = watchWalletFrozen({ main }, notMigrated, 1_000, async () => true)
    await vi.waitFor(() => expect(walletFrozenTuples()).toEqual([main]))
    stop()
    expect(walletFrozenTuples()).toEqual([])
  })

  it("freezes when the portal freezes later", async () => {
    vi.useFakeTimers()
    const isFrozen = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
    const stop = watchWalletFrozen({ main }, notMigrated, 1_000, isFrozen)
    await vi.advanceTimersByTimeAsync(0)
    expect(walletFrozenTuples()).toEqual([])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(walletFrozenTuples()).toEqual([main])
    stop()
  })

  it("leaves a migrated account unfrozen", async () => {
    const migrated = vi.fn(async () => true)
    const stop = watchWalletFrozen({ main, savings }, migrated, 1_000, async () => true)
    await vi.waitFor(() => expect(migrated).toHaveBeenCalled())
    expect(walletFrozenTuples()).toEqual([])
    stop()
  })

  it("freezes when the registry read fails", async () => {
    const failed = () => Promise.reject(new Error("rpc down"))
    const stop = watchWalletFrozen({ main }, failed, 1_000, async () => true)
    await vi.waitFor(() => expect(walletFrozenTuples()).toEqual([main]))
    stop()
  })

  it("stays unfrozen while the portal is live", async () => {
    vi.useFakeTimers()
    const migrated = vi.fn(notMigrated)
    const stop = watchWalletFrozen({ main }, migrated, 1_000, async () => false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(migrated).not.toHaveBeenCalled()
    expect(walletFrozenTuples()).toEqual([])
    stop()
  })

  it("adds Savings to the exit once its own portal freezes", async () => {
    vi.useFakeTimers()
    let savingsFrozen = false
    const isFrozen = async (t: { portal: string }) => t.portal === "0xa" || savingsFrozen
    const stop = watchWalletFrozen({ main, savings }, notMigrated, 1_000, isFrozen)
    await vi.advanceTimersByTimeAsync(0)
    expect(walletFrozenTuples()).toEqual([main])
    savingsFrozen = true
    await vi.advanceTimersByTimeAsync(1_000)
    expect(walletFrozenTuples()).toEqual([main, savings])
    stop()
  })

  it("never freezes on a frozen Savings portal alone", async () => {
    vi.useFakeTimers()
    const isFrozen = async (t: { portal: string }) => t.portal === "0xb"
    const stop = watchWalletFrozen({ main, savings }, notMigrated, 1_000, isFrozen)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(walletFrozenTuples()).toEqual([])
    stop()
  })
})
