import { describe, expect, it } from "vitest"
import { BlobDeleteForbiddenError } from "@obsidion/sdk"

import {
  ConnectBackReceiver,
  type ConnectBackContacts,
  type HandshakeBlobDeleter,
  type IssuedBlobLookup,
  type XmtpReverseResolver,
} from "../../src/xmtp/ConnectBackReceiver"
import type { Contact } from "../../src/core/storages/ContactStorage"
import type { IssuedBlobRecord } from "../../src/core/storages/IssuedBlobStorage"

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const UUID = "uuid-abc-123"
const SENDER_XMTP = "0xAbCdef0000000000000000000000000000001234"
const OWN_XMTP = "0x0000000000000000000000000000000000000000"
const HANDLE = "deadbeefdeadbeefdeadbeefdeadbeef"
const DELETION_KEY = "cafebabecafebabecafebabecafebabe"
const RESOLVED = { tag: "scanner.zk.eth", l2: "0x" + "11".repeat(32) }

const SAMPLE_RECORD: IssuedBlobRecord = {
  handle: HANDLE,
  deletionKey: DELETION_KEY,
  createdAt: 1_700_000_000_000,
}

// ---------------------------------------------------------------------------
// Hand-rolled fakes
// ---------------------------------------------------------------------------

class FakeIssued implements IssuedBlobLookup {
  lookupCalls: string[] = []
  removeCalls: string[] = []
  record: IssuedBlobRecord | null
  constructor(record: IssuedBlobRecord | null) {
    this.record = record
  }
  async lookup(uuid: string) {
    this.lookupCalls.push(uuid)
    return this.record
  }
  async remove(uuid: string) {
    this.removeCalls.push(uuid)
  }
}

class FakeResolver implements XmtpReverseResolver {
  calls: string[] = []
  impl: (addr: string) => Promise<{ tag: string; l2: string } | null>
  constructor(impl: (addr: string) => Promise<{ tag: string; l2: string } | null>) {
    this.impl = impl
  }
  async resolveByXmtp(addr: string) {
    this.calls.push(addr)
    return this.impl(addr)
  }
}

class FakeContacts implements ConnectBackContacts {
  added: Contact[] = []
  store: Contact[] = []
  consentCalls: string[] = []
  hasConsent: boolean
  constructor(hasConsent = false) {
    this.hasConsent = hasConsent
    if (hasConsent) {
      ;(this as ConnectBackContacts).allowConsent = async (addr: string) => {
        this.consentCalls.push(addr)
      }
    }
  }
  async addOrMergeContact(entry: Contact): Promise<Contact> {
    // Idempotent no-op on dup L2 address (mirrors ContactStorage.addOrMergeContact).
    const existing = this.store.find(
      (e) => e.address.toLowerCase() === entry.address.toLowerCase(),
    )
    if (existing) return existing
    this.added.push(entry)
    this.store.push(entry)
    return entry
  }
}

class FakeBlob implements HandshakeBlobDeleter {
  calls: Array<{ handle: string; deletionKey: string }> = []
  impl?: (handle: string, deletionKey: string) => Promise<void>
  async delete(handle: string, deletionKey: string) {
    this.calls.push({ handle, deletionKey })
    if (this.impl) return this.impl(handle, deletionKey)
  }
}

function build(opts: {
  record?: IssuedBlobRecord | null
  resolver?: (addr: string) => Promise<{ tag: string; l2: string } | null>
  contacts?: FakeContacts
  blob?: FakeBlob
}) {
  const issued = new FakeIssued(opts.record === undefined ? SAMPLE_RECORD : opts.record)
  const resolver = new FakeResolver(opts.resolver ?? (async () => RESOLVED))
  const contacts = opts.contacts ?? new FakeContacts()
  const blob = opts.blob ?? new FakeBlob()
  const receiver = new ConnectBackReceiver(issued, resolver, contacts, blob)
  return { receiver, issued, resolver, contacts, blob }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ConnectBackReceiver", () => {
  it("happy: matching UUID + sender resolves → adds B, deletes blob, removes entry, accepted", async () => {
    const { receiver, issued, contacts, blob } = build({})

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: true })
    expect(contacts.added).toHaveLength(1)
    expect(contacts.added[0]).toMatchObject({
      address: RESOLVED.l2,
      tag: RESOLVED.tag,
      provenance: "qr-scan",
      verified: true,
    })
    expect(blob.calls).toEqual([{ handle: HANDLE, deletionKey: DELETION_KEY }])
    expect(issued.removeCalls).toEqual([UUID])
  })

  it("edge: reverse-resolve returns null (404, no tag) → add handle-only, delete+remove, accepted (NOT deferred)", async () => {
    const { receiver, contacts, blob, issued } = build({ resolver: async () => null })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: true })
    // Handle-only: keyed on the XMTP address, no tag.
    expect(contacts.added).toHaveLength(1)
    expect(contacts.added[0]).toMatchObject({
      address: SENDER_XMTP,
      provenance: "qr-scan",
    })
    expect(contacts.added[0].tag).toBeUndefined()
    expect(blob.calls).toHaveLength(1)
    expect(issued.removeCalls).toEqual([UUID])
  })

  it("error: reverse-resolve throws (5xx) → deferred, blob NOT deleted, entry kept; retry succeeds", async () => {
    let shouldThrow = true
    const { receiver, contacts, blob, issued } = build({
      resolver: async () => {
        if (shouldThrow) throw new Error("ens-gateway 503")
        return RESOLVED
      },
    })

    const first = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })
    expect(first).toEqual({ status: "deferred", reason: "reverse-resolver-unavailable" })
    expect(contacts.added).toHaveLength(0)
    expect(blob.calls).toHaveLength(0)
    expect(issued.removeCalls).toHaveLength(0)

    // Retry once the gateway recovers.
    shouldThrow = false
    const second = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })
    expect(second).toEqual({ status: "accepted", added: true })
    expect(contacts.added).toHaveLength(1)
    expect(blob.calls).toHaveLength(1)
    expect(issued.removeCalls).toEqual([UUID])
  })

  it("edge: add ok but delete 404s (already gone) → treated as success, remove + accepted (no re-loop)", async () => {
    // The sdk HandshakeBlobService treats already-gone (404) as success — it
    // resolves rather than throwing. So a 404 delete is a clean resolve here.
    const blob = new FakeBlob()
    blob.impl = async () => {
      /* already gone — resolves (no throw) */
    }
    const { receiver, contacts, issued } = build({ blob })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: true })
    expect(contacts.added).toHaveLength(1)
    expect(issued.removeCalls).toEqual([UUID])
  })

  it("edge: delete transient error → deferred (entry kept, no remove)", async () => {
    const blob = new FakeBlob()
    blob.impl = async () => {
      throw new Error("network timeout")
    }
    const { receiver, issued } = build({ blob })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "deferred", reason: "blob-delete-failed" })
    // Add already happened (idempotent on retry), but the local entry is kept
    // so the retry can re-attempt the revoke.
    expect(issued.removeCalls).toHaveLength(0)
  })

  it("edge: unknown UUID / lost local store (reinstall) → no add, accepted", async () => {
    const { receiver, contacts, blob, issued } = build({ record: null })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: false })
    expect(contacts.added).toHaveLength(0)
    expect(blob.calls).toHaveLength(0)
    expect(issued.removeCalls).toHaveLength(0)
  })

  it("edge: sender null → no add, terminal (accepted)", async () => {
    const { receiver, contacts, issued } = build({})

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: null })

    expect(result).toEqual({ status: "accepted", added: false })
    expect(contacts.added).toHaveLength(0)
    // No lookup even attempted — null sender short-circuits.
    expect(issued.lookupCalls).toHaveLength(0)
  })

  it("edge: own-address sender → no add, terminal (accepted)", async () => {
    const { receiver, contacts } = build({})

    const result = await receiver.process({
      uuid: UUID,
      senderXmtpAddress: OWN_XMTP.toUpperCase(),
      ownXmtpAddress: OWN_XMTP,
    })

    expect(result).toEqual({ status: "accepted", added: false })
    expect(contacts.added).toHaveLength(0)
  })

  it("edge: B already a contact → no-op add, still deletes blob + accepted", async () => {
    const contacts = new FakeContacts()
    // Pre-seed an existing contact at the resolved L2 address.
    contacts.store.push({ name: "existing", address: RESOLVED.l2, addressKind: "aztec-l2" })
    const { receiver, blob, issued } = build({ contacts })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: true })
    // No NEW contact pushed (no-op merge), but blob still revoked + removed.
    expect(contacts.added).toHaveLength(0)
    expect(blob.calls).toHaveLength(1)
    expect(issued.removeCalls).toEqual([UUID])
  })

  it("optional consent: calls allowConsent after a successful add", async () => {
    const contacts = new FakeContacts(true)
    const { receiver } = build({ contacts })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: true })
    expect(contacts.consentCalls).toEqual([SENDER_XMTP])
  })

  it("edge: resolver returns null → stores a provisional xmtp-handle contact (NOT aztec-l2), deletes blob, accepted", async () => {
    const { receiver, contacts, blob, issued } = build({ resolver: async () => null })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: true })
    expect(contacts.added).toHaveLength(1)
    // Stored under a 20-byte-format kind — never the 32-byte aztec-l2 kind.
    expect(contacts.added[0].addressKind).toBe("xmtp-handle")
    expect(contacts.added[0].addressKind).not.toBe("aztec-l2")
    expect(contacts.added[0]).toMatchObject({
      address: SENDER_XMTP,
      provenance: "qr-scan",
    })
    expect(blob.calls).toHaveLength(1)
    expect(issued.removeCalls).toEqual([UUID])
  })

  it("permanent add conflict: addOrMergeContact throws → TERMINAL accepted(false), NOT deferred, blob NOT deleted", async () => {
    const throwingContacts: ConnectBackContacts = {
      addOrMergeContact: async () => {
        throw new Error("permanent storage conflict")
      },
    }
    const blob = new FakeBlob()
    const issued = new FakeIssued(SAMPLE_RECORD)
    const receiver = new ConnectBackReceiver(
      issued,
      new FakeResolver(async () => RESOLVED),
      throwingContacts,
      blob,
    )

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    // Terminal — a permanent add conflict must never re-loop.
    expect(result).toEqual({ status: "accepted", added: false })
    expect(result.status).not.toBe("deferred")
    // No blob deletion attempted, no re-loop (delete/remove untouched).
    expect(blob.calls).toHaveLength(0)
    expect(issued.removeCalls).toHaveLength(0)
  })

  it("delete 403 (BlobDeleteForbiddenError) → terminal accepted, entry removed (NOT deferred)", async () => {
    const blob = new FakeBlob()
    blob.impl = async () => {
      throw new BlobDeleteForbiddenError("Failed to delete blob: 403 Forbidden")
    }
    const { receiver, contacts, issued } = build({ blob })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    // Permanent bad-proof: contact was added, blob can't be revoked (TTL backstops).
    expect(result).toEqual({ status: "accepted", added: true })
    expect(contacts.added).toHaveLength(1)
    // Local ledger entry dropped — the corrupt key mapping is useless.
    expect(issued.removeCalls).toEqual([UUID])
  })

  it("delete generic Error → deferred, entry kept (no remove)", async () => {
    const blob = new FakeBlob()
    blob.impl = async () => {
      throw new Error("network timeout")
    }
    const { receiver, issued } = build({ blob })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "deferred", reason: "blob-delete-failed" })
    expect(issued.removeCalls).toHaveLength(0)
  })

  it("never throws: a store lookup throw surfaces as deferred (unexpected-throw)", async () => {
    const issued: IssuedBlobLookup = {
      lookup: async () => {
        throw new Error("disk read error")
      },
      remove: async () => {},
    }
    const receiver = new ConnectBackReceiver(
      issued,
      new FakeResolver(async () => RESOLVED),
      new FakeContacts(),
      new FakeBlob(),
    )

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })
    expect(result).toEqual({ status: "deferred", reason: "unexpected-throw" })
  })
})
