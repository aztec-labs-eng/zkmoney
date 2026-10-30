import { describe, expect, it, vi } from "vitest"

vi.mock("../../../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../../../src/config/oxideTuple", () => ({
  l1PublicClient: vi.fn(),
  getOxideTuple: vi.fn(),
}))
vi.mock("../../../src/features/token/oxideToken", () => ({ portalContract: vi.fn() }))

const { assertPortalLive, walletFrozenTuples, watchWalletFrozen } = await import(
  "../../../src/features/withdraw/portalFrozen"
)
const { beforeSend } = await import("../../../src/platform/storage/activeTab")
const { PortalFrozenError } = await import("../../../src/features/withdraw/portalFrozenError")

const main = { portal: "0xa" } as never
const savings = { portal: "0xb" } as never
const notMigrated = async () => false
const portals = (frozen: Set<string>) => async (t: { portal: string }) => frozen.has(t.portal)

describe("watchWalletFrozen", () => {
  it("freezes a cached page at boot once the portal reads frozen and the account has not migrated", async () => {
    const stop = watchWalletFrozen({ main }, notMigrated, async () => true)
    await vi.waitFor(() => expect(walletFrozenTuples()).toEqual([main]))
    stop()
    expect(walletFrozenTuples()).toEqual([])
  })

  it("freezes on the first send after the portal freezes, with no poll between", async () => {
    const frozen = new Set<string>()
    const stop = watchWalletFrozen({ main }, notMigrated, portals(frozen))
    await assertPortalLive()
    expect(walletFrozenTuples()).toEqual([])
    frozen.add("0xa")
    await expect(assertPortalLive()).rejects.toBeInstanceOf(PortalFrozenError)
    expect(walletFrozenTuples()).toEqual([main])
    stop()
  })

  it("refuses a migrated account's send but leaves the wallet open", async () => {
    const stop = watchWalletFrozen(
      { main },
      async () => true,
      async () => true,
    )
    await expect(assertPortalLive()).rejects.toBeInstanceOf(PortalFrozenError)
    expect(walletFrozenTuples()).toEqual([])
    stop()
  })

  it("freezes when the registry read fails", async () => {
    const failed = () => Promise.reject(new Error("rpc down"))
    const stop = watchWalletFrozen({ main }, failed, async () => true)
    await vi.waitFor(() => expect(walletFrozenTuples()).toEqual([main]))
    stop()
  })

  it("adds Savings to the exit once its own portal reads frozen", async () => {
    const frozen = new Set(["0xa"])
    const stop = watchWalletFrozen({ main, savings }, notMigrated, portals(frozen))
    await vi.waitFor(() => expect(walletFrozenTuples()).toEqual([main]))
    frozen.add("0xb")
    await expect(assertPortalLive()).rejects.toBeInstanceOf(PortalFrozenError)
    expect(walletFrozenTuples()).toEqual([main, savings])
    stop()
  })

  it("never freezes on a frozen Savings portal alone", async () => {
    const stop = watchWalletFrozen({ main, savings }, notMigrated, portals(new Set(["0xb"])))
    await assertPortalLive()
    expect(walletFrozenTuples()).toEqual([])
    stop()
  })
})

describe("the send guard", () => {
  it("never reaches the node once the portal reads frozen", async () => {
    const sendTx = vi.fn(async () => "0xhash")
    const node = beforeSend({ sendTx, getBlockNumber: async () => 1 }, () =>
      assertPortalLive(async () => true),
    )
    await expect(node.sendTx()).rejects.toBeInstanceOf(PortalFrozenError)
    expect(sendTx).not.toHaveBeenCalled()
    expect(await node.getBlockNumber()).toBe(1)
  })

  it("sends while the portal is live, and when the read fails", async () => {
    const sendTx = vi.fn(async () => "0xhash")
    const live = beforeSend({ sendTx }, () => assertPortalLive(async () => false))
    const unread = beforeSend({ sendTx }, () =>
      assertPortalLive(() => Promise.reject(new Error("rpc down"))),
    )
    await live.sendTx()
    await unread.sendTx()
    expect(sendTx).toHaveBeenCalledTimes(2)
  })
})
