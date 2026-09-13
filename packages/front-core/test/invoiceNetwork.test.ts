import { describe, expect, it, vi } from "vitest"
import { invoiceNetworkTimestamp } from "../src/core/invoiceNetwork"

const node = (over = {}) => ({
  getNodeInfo: vi.fn(async () => ({
    l1ChainId: 11155111,
    rollupVersion: 5,
    l1ContractAddresses: { rollupAddress: "0x123" },
    ...over,
  })),
  getBlockData: vi.fn(async () => ({ header: { globalVariables: { timestamp: 123456789n } } })),
})
describe("invoice RPC selection", () => {
  it("reads the clock from the selected RPC after checking both deployments", async () => {
    const selected = node(),
      wallet = node()
    expect(await invoiceNetworkTimestamp(selected as never, wallet as never)).toBe(123456789)
    expect(selected.getBlockData).toHaveBeenCalledWith("latest")
    expect(wallet.getBlockData).not.toHaveBeenCalled()
  })
  it.each([{ l1ChainId: 1 }, { rollupVersion: 4 }, { l1ContractAddresses: { rollupAddress: "0x456" } }])(
    "refuses mismatched network identity %#",
    async (over) => {
      const selected = node(over)
      await expect(invoiceNetworkTimestamp(selected as never, node() as never)).rejects.toThrow("different rollups")
      expect(selected.getBlockData).not.toHaveBeenCalled()
    },
  )
  it("refuses a node with no current block", async () => {
    const selected = node()
    selected.getBlockData.mockResolvedValue(undefined as never)
    await expect(invoiceNetworkTimestamp(selected as never, node() as never)).rejects.toThrow("no latest block")
  })
})
