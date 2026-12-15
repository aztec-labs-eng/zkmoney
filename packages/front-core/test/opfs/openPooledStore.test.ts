import { describe, expect, it, vi } from "vitest"

const { open } = vi.hoisted(() => ({ open: vi.fn() }))
// eslint-disable-next-line no-restricted-syntax -- ZKM-2188
vi.mock("@aztec-labs/kv-store/sqlite-opfs", async () => ({
  ...(await vi.importActual<object>("@aztec-labs/kv-store/sqlite-opfs")),
  AztecSQLiteOPFSStore: { open },
}))

vi.resetModules()
const { openPooledStore } = await import("../../src/opfs/openPooledStore")
const openWallet = () => openPooledStore({} as never, "wallet_9", ".aztec-kv-wallet_9")

describe("openPooledStore", () => {
  it("reports Safari's refusal of a file another page holds as held elsewhere", async () => {
    const refusal = new Error("The object is in an invalid state.")
    open.mockRejectedValueOnce(refusal)
    const error = await openWallet().catch((e: unknown) => e)
    expect((error as Error).name).toBe("SqlitePoolBusyError")
    expect((error as Error).cause).toBe(refusal)
  })

  it("passes any other failure through unchanged", async () => {
    const failure = new Error("Failed to read at offset")
    open.mockRejectedValueOnce(failure)
    await expect(openWallet()).rejects.toBe(failure)
  })
})
