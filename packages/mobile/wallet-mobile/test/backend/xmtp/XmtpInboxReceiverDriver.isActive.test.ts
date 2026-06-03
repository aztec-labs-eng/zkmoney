import { describe, it, expect, beforeEach, vi } from "vitest"

import {
  XmtpInboxReceiverDriver,
  type CurrentAccountInfo,
  type TransferReceiverLike,
  type XmtpClientManagerLike,
} from "../../../src/backend/xmtp/XmtpInboxReceiverDriver"
import type { IStorageAdapter } from "@obsidion/front-core"

class InMemoryStorage implements IStorageAdapter {
  store = new Map<string, string>()
  async getItem(key: string) {
    return this.store.get(key) ?? null
  }
  async setItem(key: string, value: string) {
    this.store.set(key, value)
  }
  async removeItem(key: string) {
    this.store.delete(key)
  }
}

const ACCOUNT: CurrentAccountInfo = { tag: "self", l2Address: "0xself", rollupId: "0xrollup" }

// A consented SDK-shaped conversation; `isActive` omitted entirely when undefined.
function conv(id: string, isActive?: boolean): any {
  return {
    id,
    consentState: async () => "allowed",
    ...(isActive === undefined ? {} : { isActive: () => isActive }),
  }
}

function buildDriver(
  conversations: any[],
  messagesAfter = vi.fn(async () => []),
): { driver: XmtpInboxReceiverDriver; messagesAfter: typeof messagesAfter } {
  const xmtp: XmtpClientManagerLike = {
    isReady: () => true,
    get installationId() {
      return "install-A"
    },
    listConversations: async () => conversations,
    messagesAfter: messagesAfter as unknown as XmtpClientManagerLike["messagesAfter"],
  }
  const receiver: TransferReceiverLike = {
    processMessage: vi.fn(async () => ({ status: "duplicate" }) as never),
  }
  const driver = new XmtpInboxReceiverDriver({
    xmtp,
    receiver,
    currentAccount: async () => ACCOUNT,
    asyncStorage: new InMemoryStorage(),
  })
  return { driver, messagesAfter }
}

describe("XmtpInboxReceiverDriver — inactive-conversation guard (R7a)", () => {
  beforeEach(() => XmtpInboxReceiverDriver.resetInstance())

  it("skips messagesAfter (and the inactive-sync throw) for inactive conversations", async () => {
    const { driver, messagesAfter } = buildDriver([conv("active", true), conv("inactive", false)])
    await driver.pollOnce()
    const visited = messagesAfter.mock.calls.map((c) => (c[0] as { id: string }).id)
    expect(visited).toContain("active")
    expect(visited).not.toContain("inactive")
  })

  it("treats a conversation without isActive() as active (defensive)", async () => {
    const { driver, messagesAfter } = buildDriver([conv("legacy")])
    await driver.pollOnce()
    const visited = messagesAfter.mock.calls.map((c) => (c[0] as { id: string }).id)
    expect(visited).toContain("legacy")
  })

  it("treats an isActive() that throws as active (does not silently drop)", async () => {
    const throwing: any = {
      id: "throwy",
      consentState: async () => "allowed",
      isActive: () => {
        throw new Error("isActive boom")
      },
    }
    const { driver, messagesAfter } = buildDriver([throwing])
    await driver.pollOnce()
    const visited = messagesAfter.mock.calls.map((c) => (c[0] as { id: string }).id)
    expect(visited).toContain("throwy")
  })
})
