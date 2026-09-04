import { describe, expect, it, vi } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import type { IStorageAdapter } from "@obsidion/front-core"
import {
  linkBootstrapIdentity,
  xmtpBootstrapLinkedStorageKey,
  type BootstrapLinkClient,
} from "../src/platform/xmtp/WebXmtpClient"

const BOOTSTRAP = privateKeyToAccount(`0x${"11".repeat(32)}`)
const INBOX_KEY = "0x" + "22".repeat(20)

function memoryStorage(seed: Record<string, string> = {}): IStorageAdapter {
  const map = new Map(Object.entries(seed))
  return {
    getItem: async (k) => map.get(k) ?? null,
    setItem: async (k, v) => void map.set(k, v),
    removeItem: async (k) => void map.delete(k),
    clear: async () => map.clear(),
  }
}

function fakeClient(identifiers: string[]) {
  const inboxState = vi.fn(async () => ({
    accountIdentifiers: identifiers.map((identifier) => ({ identifier })),
  }))
  const unsafe_addAccount = vi.fn(async () => undefined)
  const client: BootstrapLinkClient = {
    inboxId: "inbox-1",
    preferences: { inboxState },
    unsafe_addAccount,
  }
  return { client, inboxState, unsafe_addAccount }
}

describe("linkBootstrapIdentity", () => {
  it("adds the bootstrap EOA when the inbox lacks it, then sets the flag", async () => {
    const storage = memoryStorage()
    const { client, unsafe_addAccount } = fakeClient([INBOX_KEY])

    await linkBootstrapIdentity(client, BOOTSTRAP, storage)

    expect(unsafe_addAccount).toHaveBeenCalledTimes(1)
    const [signer, reassign] = unsafe_addAccount.mock.calls[0] as unknown as [
      { getIdentifier(): { identifier: string } },
      boolean,
    ]
    expect(signer.getIdentifier().identifier).toBe(BOOTSTRAP.address)
    expect(reassign).toBe(true)
    expect(await storage.getItem(xmtpBootstrapLinkedStorageKey("inbox-1"))).toBe("1")
  })

  it("only sets the flag when the inbox already lists the address (any casing)", async () => {
    const storage = memoryStorage()
    const { client, unsafe_addAccount } = fakeClient([INBOX_KEY, BOOTSTRAP.address.toLowerCase()])

    await linkBootstrapIdentity(client, BOOTSTRAP, storage)

    expect(unsafe_addAccount).not.toHaveBeenCalled()
    expect(await storage.getItem(xmtpBootstrapLinkedStorageKey("inbox-1"))).toBe("1")
  })

  it("skips the network read once the flag is set", async () => {
    const storage = memoryStorage({ [xmtpBootstrapLinkedStorageKey("inbox-1")]: "1" })
    const { client, inboxState, unsafe_addAccount } = fakeClient([])

    await linkBootstrapIdentity(client, BOOTSTRAP, storage)

    expect(inboxState).not.toHaveBeenCalled()
    expect(unsafe_addAccount).not.toHaveBeenCalled()
  })

  it("leaves the flag unset when the add throws, so the next start retries", async () => {
    const storage = memoryStorage()
    const { client, unsafe_addAccount } = fakeClient([])
    unsafe_addAccount.mockRejectedValueOnce(new Error("network"))

    await expect(linkBootstrapIdentity(client, BOOTSTRAP, storage)).rejects.toThrow("network")
    expect(await storage.getItem(xmtpBootstrapLinkedStorageKey("inbox-1"))).toBeNull()
  })
})
