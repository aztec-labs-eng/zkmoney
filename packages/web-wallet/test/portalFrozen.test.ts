import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../src/config/oxideTuple", () => ({ l1PublicClient: vi.fn() }))
vi.mock("../src/features/token/oxideToken", () => ({ portalContract: vi.fn() }))

const { walletFrozenTuple, watchWalletFrozen } = await import(
  "../src/features/withdraw/portalFrozen"
)

const tuple = { portal: "0xa" } as never

describe("watchWalletFrozen", () => {
  afterEach(() => vi.useRealTimers())

  it("freezes a cached page at boot once the portal reads frozen and the account has not migrated", async () => {
    const stop = watchWalletFrozen(
      tuple,
      async () => false,
      1_000,
      async () => true,
    )
    await vi.waitFor(() => expect(walletFrozenTuple()).toBe(tuple))
    stop()
    expect(walletFrozenTuple()).toBeNull()
  })

  it("freezes when the portal freezes later", async () => {
    vi.useFakeTimers()
    const isFrozen = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
    const stop = watchWalletFrozen(tuple, async () => false, 1_000, isFrozen)
    await vi.advanceTimersByTimeAsync(0)
    expect(walletFrozenTuple()).toBeNull()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(walletFrozenTuple()).toBe(tuple)
    stop()
  })

  it("leaves a migrated account unfrozen", async () => {
    const migrated = vi.fn(async () => true)
    const stop = watchWalletFrozen(tuple, migrated, 1_000, async () => true)
    await vi.waitFor(() => expect(migrated).toHaveBeenCalled())
    expect(walletFrozenTuple()).toBeNull()
    stop()
  })

  it("freezes when the registry read fails", async () => {
    const stop = watchWalletFrozen(
      tuple,
      () => Promise.reject(new Error("rpc down")),
      1_000,
      async () => true,
    )
    await vi.waitFor(() => expect(walletFrozenTuple()).toBe(tuple))
    stop()
  })

  it("stays unfrozen while the portal is live", async () => {
    vi.useFakeTimers()
    const migrated = vi.fn(async () => false)
    const stop = watchWalletFrozen(tuple, migrated, 1_000, async () => false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(migrated).not.toHaveBeenCalled()
    expect(walletFrozenTuple()).toBeNull()
    stop()
  })
})
