import { memoryStore } from "@obsidion/front-core"
import { describe, expect, it, vi } from "vitest"
import {
  activateTab,
  isActiveTab,
  revokeTab,
  sendOnlyWhileActive,
  type TabState,
} from "../../../src/platform/storage/activeTab"

const pendingTab = () => memoryStore<TabState>("pending")

describe("active tab", () => {
  it("is active only between activation and revocation, and never again after", () => {
    const tab = pendingTab()
    expect(isActiveTab(tab)).toBe(false)
    activateTab(tab)
    expect(isActiveTab(tab)).toBe(true)
    revokeTab(tab)
    expect(() => activateTab(tab)).toThrow(expect.objectContaining({ code: "invariant" }))
    expect(isActiveTab(tab)).toBe(false)
  })

  it("sends no transaction from a revoked tab, and still reads the node", async () => {
    const tab = pendingTab()
    activateTab(tab)
    const sendTx = vi.fn(async () => {})
    const node = sendOnlyWhileActive({ sendTx, getBlockNumber: async () => 7 }, tab)
    await node.sendTx()
    revokeTab(tab)
    await expect(node.sendTx()).rejects.toMatchObject({
      code: "withdrawal.inactiveTab",
      data: { state: "revoked" },
    })
    expect(sendTx).toHaveBeenCalledTimes(1)
    expect(await node.getBlockNumber()).toBe(7)
  })
})
