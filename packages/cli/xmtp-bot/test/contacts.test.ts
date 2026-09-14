import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ContactStorage } from "@obsidion/front-core/dist/core/storages/ContactStorage.js"
import { FileStorageAdapter } from "../src/pipeline/fileStorage.ts"
import { persistScannedContact, resolveRecipient, lookupXmtpBinding } from "../src/contacts.ts"

const L2 = "0x" + "0e".repeat(32)
const XMTP = "0x" + "44".repeat(20)

let dir: string
let storage: FileStorageAdapter

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "xmtp-bot-contacts-"))
  storage = new FileStorageAdapter(join(dir, "store.json"))
  // ContactStorage is a singleton keyed on first get(); reset between tests when the seam exists.
  ;(ContactStorage as unknown as { resetInstance?: () => void }).resetInstance?.()
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

function contacts() {
  return ContactStorage.get(storage)
}

describe("scanned-contact persistence and recipient resolution", () => {
  test("scan persists the packet identity; send resolves it without the Registry", async () => {
    await persistScannedContact(contacts(), storage, {
      version: "1:31337",
      kind: "handshake",
      xmtpHandle: XMTP,
      uuid: "u-1",
      l2Address: L2,
      tag: "alice",
    })
    const resolveTag = vi.fn(async () => {
      throw new Error("registry down")
    })
    const resolved = await resolveRecipient({
      recipient: "alice",
      contacts: contacts(),
      storage,
      resolveTag,
    })
    expect(resolved.l2Address).toBe(L2)
    expect(resolved.xmtpAddress).toBe(XMTP)
    expect(await lookupXmtpBinding(storage, "alice")).toBe(XMTP)
  })

  test("unknown tag falls through to the Registry", async () => {
    const resolveTag = vi.fn(async () => ({
      status: "resolved" as const,
      account: "0x00000000000000000000000000000000000000aa",
      l2Address: L2,
      rollupId: "sandbox",
      sipaStealthPublicKey: { x: 1n, y: 2n },
      xmtpAddress: XMTP,
    }))
    const resolved = await resolveRecipient({
      recipient: "bob",
      contacts: contacts(),
      storage,
      resolveTag,
    })
    expect(resolveTag).toHaveBeenCalledWith("bob")
    expect(resolved.l2Address).toBe(L2)
  })

  test("both paths missing produces an error naming them", async () => {
    const resolveTag = vi.fn(async () => ({ status: "notFound" } as never))
    await expect(
      resolveRecipient({ recipient: "ghost", contacts: contacts(), storage, resolveTag }),
    ).rejects.toThrow(/contact-store.*Registry|Registry.*contact-store/s)
  })
})
