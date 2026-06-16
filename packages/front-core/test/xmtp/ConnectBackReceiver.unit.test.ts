import { describe, expect, it } from "vitest"

import {
  ConnectBackReceiver,
  type ConnectBackContacts,
  type IssuedConnectLookup,
  type XmtpReverseResolver,
} from "../../src/xmtp/ConnectBackReceiver"
import type { Contact } from "../../src/core/storages/ContactStorage"
import type { IssuedConnectRecord } from "../../src/core/storages/IssuedConnectStorage"

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const UUID = "uuid-abc-123"
const SENDER_XMTP = "0xAbCdef0000000000000000000000000000001234"
const OWN_XMTP = "0x0000000000000000000000000000000000000000"
const RESOLVED = { tag: "scanner.zk.eth", l2: "0x" + "11".repeat(32) }

// Serverless record: the vestigial handle/deletionKey are empty strings
// (recordHandshake writes them so the validator still passes; they are unused
// by the receiver, which no longer revokes a server blob).
const SAMPLE_RECORD: IssuedConnectRecord = {
  handle: "",
  deletionKey: "",
  createdAt: 1_700_000_000_000,
}

// ---------------------------------------------------------------------------
// Hand-rolled fakes
// ---------------------------------------------------------------------------

/** Stateful issued ledger — `remove` actually clears so single-add can be tested. */
class FakeIssued implements IssuedConnectLookup {
  lookupCalls: string[] = []
  removeCalls: string[] = []
  private entries = new Map<string, IssuedConnectRecord>()
  constructor(record: IssuedConnectRecord | null) {
    if (record) this.entries.set(UUID, record)
  }
  async lookup(uuid: string) {
    this.lookupCalls.push(uuid)
    return this.entries.get(uuid) ?? null
  }
  async remove(uuid: string) {
    this.removeCalls.push(uuid)
    this.entries.delete(uuid)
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

function build(opts: {
  record?: IssuedConnectRecord | null
  resolver?: (addr: string) => Promise<{ tag: string; l2: string } | null>
  contacts?: FakeContacts
}) {
  const issued = new FakeIssued(opts.record === undefined ? SAMPLE_RECORD : opts.record)
  const resolver = new FakeResolver(opts.resolver ?? (async () => RESOLVED))
  const contacts = opts.contacts ?? new FakeContacts()
  const receiver = new ConnectBackReceiver(issued, resolver, contacts)
  return { receiver, issued, resolver, contacts }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ConnectBackReceiver (serverless)", () => {
  it("happy: matching UUID + sender resolves → adds B, removes entry, accepted (NO blob delete)", async () => {
    const { receiver, issued, contacts } = build({})

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: true })
    expect(contacts.added).toHaveLength(1)
    expect(contacts.added[0]).toMatchObject({
      address: RESOLVED.l2,
      tag: RESOLVED.tag,
      provenance: "qr-scan",
      verified: true,
    })
    expect(issued.removeCalls).toEqual([UUID])
  })

  it("integration: a second connect-back for the same (removed) UUID → no double-add, accepted(false)", async () => {
    const { receiver, issued, contacts } = build({})

    const first = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })
    expect(first).toEqual({ status: "accepted", added: true })
    expect(contacts.added).toHaveLength(1)
    expect(issued.removeCalls).toEqual([UUID])

    // The uuid was removed on the first add — a replay finds nothing.
    const second = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })
    expect(second).toEqual({ status: "accepted", added: false })
    expect(contacts.added).toHaveLength(1) // unchanged — no double-add
  })

  it("edge: reverse-resolve returns null (404, no tag) → add handle-only, remove, accepted (NOT deferred)", async () => {
    const { receiver, contacts, issued } = build({ resolver: async () => null })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: true })
    // Handle-only: keyed on the XMTP address, no tag.
    expect(contacts.added).toHaveLength(1)
    expect(contacts.added[0]).toMatchObject({
      address: SENDER_XMTP,
      provenance: "qr-scan",
    })
    expect(contacts.added[0].tag).toBeUndefined()
    expect(issued.removeCalls).toEqual([UUID])
  })

  it("edge: resolver null → provisional xmtp-handle contact (NOT aztec-l2), removed, accepted", async () => {
    const { receiver, contacts, issued } = build({ resolver: async () => null })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: true })
    expect(contacts.added[0].addressKind).toBe("xmtp-handle")
    expect(contacts.added[0].addressKind).not.toBe("aztec-l2")
    expect(issued.removeCalls).toEqual([UUID])
  })

  it("error: reverse-resolve throws (5xx) → deferred, entry kept; retry succeeds", async () => {
    let shouldThrow = true
    const { receiver, contacts, issued } = build({
      resolver: async () => {
        if (shouldThrow) throw new Error("ens-gateway 503")
        return RESOLVED
      },
    })

    const first = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })
    expect(first).toEqual({ status: "deferred", reason: "reverse-resolver-unavailable" })
    expect(contacts.added).toHaveLength(0)
    // Entry kept (cursor holds) so the retry re-attempts cleanly.
    expect(issued.removeCalls).toHaveLength(0)

    shouldThrow = false
    const second = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })
    expect(second).toEqual({ status: "accepted", added: true })
    expect(contacts.added).toHaveLength(1)
    expect(issued.removeCalls).toEqual([UUID])
  })

  it("edge: unknown UUID / lost local store (reinstall) → no add, accepted", async () => {
    const { receiver, contacts, issued } = build({ record: null })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: false })
    expect(contacts.added).toHaveLength(0)
    expect(issued.removeCalls).toHaveLength(0)
  })

  it("edge: sender null → no add, terminal (accepted), no lookup", async () => {
    const { receiver, contacts, issued } = build({})

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: null })

    expect(result).toEqual({ status: "accepted", added: false })
    expect(contacts.added).toHaveLength(0)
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

  it("edge: B already a contact → no-op add, still removes entry + accepted", async () => {
    const contacts = new FakeContacts()
    contacts.store.push({ name: "existing", address: RESOLVED.l2, addressKind: "aztec-l2" })
    const { receiver, issued } = build({ contacts })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: true })
    expect(contacts.added).toHaveLength(0) // no NEW contact pushed
    expect(issued.removeCalls).toEqual([UUID])
  })

  it("optional consent: calls allowConsent after a successful add", async () => {
    const contacts = new FakeContacts(true)
    const { receiver } = build({ contacts })

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: true })
    expect(contacts.consentCalls).toEqual([SENDER_XMTP])
  })

  it("permanent add conflict: addOrMergeContact throws → TERMINAL accepted(false), entry NOT removed", async () => {
    const throwingContacts: ConnectBackContacts = {
      addOrMergeContact: async () => {
        throw new Error("permanent storage conflict")
      },
    }
    const issued = new FakeIssued(SAMPLE_RECORD)
    const receiver = new ConnectBackReceiver(
      issued,
      new FakeResolver(async () => RESOLVED),
      throwingContacts,
    )

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })

    expect(result).toEqual({ status: "accepted", added: false })
    expect(result.status).not.toBe("deferred")
    expect(issued.removeCalls).toHaveLength(0)
  })

  it("never throws: a store lookup throw surfaces as deferred (unexpected-throw)", async () => {
    const issued: IssuedConnectLookup = {
      lookup: async () => {
        throw new Error("disk read error")
      },
      remove: async () => {},
    }
    const receiver = new ConnectBackReceiver(
      issued,
      new FakeResolver(async () => RESOLVED),
      new FakeContacts(),
    )

    const result = await receiver.process({ uuid: UUID, senderXmtpAddress: SENDER_XMTP })
    expect(result).toEqual({ status: "deferred", reason: "unexpected-throw" })
  })
})
