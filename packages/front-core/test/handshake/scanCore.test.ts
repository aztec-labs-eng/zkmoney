import { describe, expect, it, vi } from "vitest"
import { createContacts } from "../../src/engine/contacts/contacts"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { WalletError } from "../../src/engine/errors"
import {
  runQRHandshakeScan,
  buildScannedContact,
  navigateIdFor,
  isSupportedConnectVersion,
  matchesRegistry,
  type HandshakeInlinePacket,
  type QRHandshakeScanDeps,
} from "../../src/index.js"

/**
 * Serverless scanner-flow test. The pure `runQRHandshakeScan` core composes the
 * injected decodeInline + add collaborators and emits a
 * discriminated result the React layer navigates on. `decodeInline` is mocked
 * here, so the fake (non-canonical) addresses below never hit the real codec.
 */

const FIXED_UUID = "deadbeef-cafe-400d-8011-223344556677"
const SHARER_OWNER = "0xSHARER0000000000000000000000000000000001"
const SHARER_L2 = "0xL2SHARER"
const PKT = "Zm9vYmFyYmF6cXV4" // an opaque base64url packet token (mock ignores it)

// A well-formed handshake link the scanner emits as the raw QR string. The host carries no
// identity, so the tagged / tag-less distinction lives in the decoded packet, not here.
const CONNECT_LINK = `https://wallet.staging.zk.money/connect#${PKT}`
// A legacy bare-tag link the OLD `openTag` path handles.
const BARE_TAG_LINK = "https://bob.zk.money"

function packet(overrides: Partial<HandshakeInlinePacket> = {}): HandshakeInlinePacket {
  return {
    version: "1.0:testnet",
    kind: "handshake",
    bootstrapOwner: SHARER_OWNER,
    uuid: FIXED_UUID,
    l2Address: SHARER_L2,
    tag: "alice",
    ...overrides,
  }
}

function makeDeps(overrides: Partial<QRHandshakeScanDeps> = {}): {
  deps: QRHandshakeScanDeps
  decodeInline: ReturnType<typeof vi.fn>
  mergeContact: ReturnType<typeof vi.fn>
} {
  const decodeInline = vi.fn(() => packet())
  const mergeContact = vi.fn(async (entry) => entry)

  const deps: QRHandshakeScanDeps = {
    decodeInline: decodeInline as unknown as QRHandshakeScanDeps["decodeInline"],
    mergeContact: mergeContact as unknown as QRHandshakeScanDeps["mergeContact"],
    ownBootstrapOwner: "0xME0000000000000000000000000000000000aaaa",
    ownL2Address: "0xL2ME",
    log: () => {},
    ...overrides,
  }
  return { deps, decodeInline, mergeContact }
}

describe("runQRHandshakeScan (serverless scanner flow)", () => {
  it("happy: scan → decode packet → add sharer → navigate", async () => {
    const { deps, decodeInline, mergeContact } = makeDeps()

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    // Decoded locally from the fragment packet — no server fetch.
    expect(decodeInline).toHaveBeenCalledTimes(1)
    expect(decodeInline).toHaveBeenCalledWith(PKT)

    expect(mergeContact).toHaveBeenCalledTimes(1)
    expect(mergeContact).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "alice",
        tag: "alice",
        address: SHARER_L2,
        addressKind: "aztec-l2",
        provenance: "qr-scan",
      }),
    )

    expect(result.kind).toBe("handshake")
    if (result.kind === "handshake") {
      expect(result.navigateId).toBe("alice")
    }
  })

  it("registry: tag resolves and claims MATCH → contact verified:true", async () => {
    const verifyTag = vi.fn(async () => ({
      status: "resolved" as const,
      l2Address: SHARER_L2,
      bootstrapOwner: SHARER_OWNER,
    }))
    const { deps, mergeContact } = makeDeps({ verifyTag })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(verifyTag).toHaveBeenCalledWith("alice")
    expect(mergeContact).toHaveBeenCalledWith(
      expect.objectContaining({ tag: "alice", verified: true }),
    )
    expect(result.kind).toBe("handshake")
  })

  it("registry: packet omits L2 but tag resolves → stores registry L2, not the bootstrap owner", async () => {
    const verifyTag = vi.fn(async () => ({
      status: "resolved" as const,
      l2Address: SHARER_L2,
      bootstrapOwner: SHARER_OWNER,
    }))
    const { deps, mergeContact } = makeDeps({
      decodeInline: (() =>
        packet({ l2Address: undefined })) as unknown as QRHandshakeScanDeps["decodeInline"],
      verifyTag,
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(mergeContact).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "alice",
        tag: "alice",
        address: SHARER_L2,
        addressKind: "aztec-l2",
        verified: true,
      }),
    )
    expect(result.kind).toBe("handshake")
  })

  it("registry: tag resolves but L2 address MISMATCHES → reject, no add", async () => {
    const verifyTag = vi.fn(async () => ({
      status: "resolved" as const,
      l2Address: "0xNOTTHESHARER",
      bootstrapOwner: SHARER_OWNER,
    }))
    const { deps, mergeContact } = makeDeps({ verifyTag })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(result).toEqual({ kind: "error", code: "connect.tagMismatch" })
    expect(mergeContact).not.toHaveBeenCalled()
  })

  it("registry: tag resolves but bootstrap owner MISMATCHES → reject, no add", async () => {
    const verifyTag = vi.fn(async () => ({
      status: "resolved" as const,
      l2Address: SHARER_L2,
      bootstrapOwner: "0ximposter",
    }))
    const { deps, mergeContact } = makeDeps({ verifyTag })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(result).toEqual({ kind: "error", code: "connect.tagMismatch" })
    expect(mergeContact).not.toHaveBeenCalled()
  })

  it("registry: tag NOT registered (non-discoverable) → add verified:false", async () => {
    const verifyTag = vi.fn(async () => ({ status: "notFound" as const }))
    const { deps, mergeContact } = makeDeps({ verifyTag })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(verifyTag).toHaveBeenCalledWith("alice")
    expect(mergeContact).toHaveBeenCalledWith(expect.objectContaining({ verified: false }))
    expect(result.kind).toBe("handshake")
  })

  it("registry: transient failure (verifyTag throws) → refused as unchecked, NO add", async () => {
    const verifyTag = vi.fn(async () => {
      throw new Error("L1 RPC failed (503)")
    })
    const { deps, mergeContact } = makeDeps({ verifyTag })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(result).toEqual({
      kind: "error",
      code: "connect.unchecked",
      detail: expect.stringContaining("503"),
    })
    expect(mergeContact).not.toHaveBeenCalled()
  })

  it("registry: tag's record on another rollup → rejected, NO add", async () => {
    const { deps, mergeContact } = makeDeps({
      verifyTag: async () => ({ status: "staleRollup" }),
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(result).toEqual({ kind: "error", code: "connect.tagMismatch" })
    expect(mergeContact).not.toHaveBeenCalled()
  })

  it("registry: tag-less packet → verify skipped (verifyTag not called), add verified:false (lower-trust path)", async () => {
    const verifyTag = vi.fn(async () => ({
      status: "resolved" as const,
      l2Address: SHARER_L2,
      bootstrapOwner: SHARER_OWNER,
    }))
    const { deps, mergeContact } = makeDeps({
      verifyTag,
      decodeInline: (() =>
        packet({ tag: undefined })) as unknown as QRHandshakeScanDeps["decodeInline"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    // No registry integrity guard for a tag-less packet — accepted, documented.
    expect(verifyTag).not.toHaveBeenCalled()
    expect(mergeContact).toHaveBeenCalledWith(expect.objectContaining({ verified: false }))
    expect(result.kind).toBe("handshake")
  })

  it("matchesRegistry: agreeing l2 + bootstrap owner → match; either contradiction → mismatch; no overlap → indeterminate", () => {
    expect(matchesRegistry(packet(), { l2Address: SHARER_L2, bootstrapOwner: SHARER_OWNER })).toBe(
      "match",
    )
    expect(
      matchesRegistry(packet(), {
        l2Address: SHARER_L2.toUpperCase(),
        bootstrapOwner: SHARER_OWNER.toUpperCase(),
      }),
    ).toBe("match")
    expect(matchesRegistry(packet(), { l2Address: "0xwrong" })).toBe("mismatch")
    expect(matchesRegistry(packet(), { bootstrapOwner: "0xwrong" })).toBe("mismatch")
    expect(matchesRegistry(packet(), {})).toBe("indeterminate")
  })

  it("edge: sharer already a contact → no-op add", async () => {
    const existing = buildScannedContact(packet())!
    const mergeContact = vi.fn(async () => existing)
    const { deps } = makeDeps({
      mergeContact: mergeContact as unknown as QRHandshakeScanDeps["mergeContact"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(mergeContact).toHaveBeenCalledTimes(1)
    expect(result.kind).toBe("handshake")
  })

  it.each([
    ["another tag", { name: "Alice", tag: "alice2", address: SHARER_L2 }],
    ["no tag", { name: "alice", address: SHARER_L2 }],
  ])("conflict: the stored row that matched has %s → conflict", async (_, existing) => {
    const { deps } = makeDeps({
      mergeContact: (async () => existing) as QRHandshakeScanDeps["mergeContact"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(result).toEqual({ kind: "conflict", contact: existing })
  })

  it("edge: self-scan (own bootstrap owner) → ignored (no add)", async () => {
    const { deps, mergeContact } = makeDeps({
      decodeInline: (() =>
        packet({
          bootstrapOwner: "0xME0000000000000000000000000000000000AAAA",
        })) as unknown as QRHandshakeScanDeps["decodeInline"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(result.kind).toBe("self-scan")
    expect(mergeContact).not.toHaveBeenCalled()
  })

  it("edge: self-scan (own L2 address) → ignored", async () => {
    const { deps, mergeContact } = makeDeps({
      decodeInline: (() =>
        packet({
          bootstrapOwner: SHARER_OWNER,
          l2Address: "0xL2ME",
        })) as unknown as QRHandshakeScanDeps["decodeInline"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(result.kind).toBe("self-scan")
    expect(mergeContact).not.toHaveBeenCalled()
  })

  it("error: a tampered / garbage packet → decode throws → Invalid QR, no add", async () => {
    const decodeInline = vi.fn(() => {
      throw new WalletError("connect.invalid", "Invalid handshake packet")
    })
    const { deps, mergeContact } = makeDeps({
      decodeInline: decodeInline as unknown as QRHandshakeScanDeps["decodeInline"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(result).toEqual({ kind: "error", code: "connect.invalid" })
    expect(mergeContact).not.toHaveBeenCalled()
  })

  it("error: an unsupported kind (future privacy) → Invalid QR, no add", async () => {
    const { deps, mergeContact } = makeDeps({
      // A kind the codec might one day emit but the scanner doesn't yet handle.
      decodeInline: (() =>
        packet({
          kind: "privacy" as unknown as HandshakeInlinePacket["kind"],
        })) as unknown as QRHandshakeScanDeps["decodeInline"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(result).toEqual({ kind: "error", code: "connect.invalid" })
    expect(mergeContact).not.toHaveBeenCalled()
  })

  it("error: unknown connect version → rejected as Invalid QR, no add (R2/R11)", async () => {
    const { deps, mergeContact } = makeDeps({
      decodeInline: (() =>
        packet({ version: "9.9:testnet" })) as unknown as QRHandshakeScanDeps["decodeInline"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(result).toEqual({ kind: "error", code: "connect.invalid" })
    expect(mergeContact).not.toHaveBeenCalled()
  })

  it("error: a failed contact-book write → its own code, not Invalid QR", async () => {
    const { deps } = makeDeps({
      mergeContact: async () => {
        throw new Error("contact book closed")
      },
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(result).toEqual({ kind: "error", code: "contact.unsaved" })
  })

  it("fallback: a bare-tag link is NOT a connect → falls back to the legacy openTag path (no decode)", async () => {
    const { deps, decodeInline, mergeContact } = makeDeps()

    const result = await runQRHandshakeScan(BARE_TAG_LINK, deps)

    expect(decodeInline).not.toHaveBeenCalled()
    expect(mergeContact).not.toHaveBeenCalled()
    expect(result).toEqual({ kind: "not-a-connect", bareTag: "bob" })
  })

  it("tag-less packet without L2: stores a pending handshake row, no tag", async () => {
    const { deps, mergeContact } = makeDeps({
      decodeInline: (() =>
        packet({
          l2Address: undefined,
          tag: undefined,
        })) as unknown as QRHandshakeScanDeps["decodeInline"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)

    expect(mergeContact).toHaveBeenCalledWith(
      expect.objectContaining({
        name: SHARER_OWNER,
        address: SHARER_OWNER,
        addressKind: "pending-handshake",
        provenance: "qr-scan",
      }),
    )
    expect(result.kind).toBe("handshake-pending")
    if (result.kind === "handshake-pending") {
      expect(result.contact.addressKind).toBe("pending-handshake")
    }
  })
})

describe("isSupportedConnectVersion", () => {
  it("accepts the current format part regardless of chain", () => {
    expect(isSupportedConnectVersion("1.0:testnet")).toBe(true)
    expect(isSupportedConnectVersion("1.0:sandbox")).toBe(true)
  })
  it("rejects an unknown format, empty, or non-string", () => {
    expect(isSupportedConnectVersion("9.9:testnet")).toBe(false)
    expect(isSupportedConnectVersion("")).toBe(false)
    expect(isSupportedConnectVersion(undefined as unknown as string)).toBe(false)
  })
})

describe("buildScannedContact / navigateIdFor", () => {
  it("uses the packet tag as both display name and tag", () => {
    const c = buildScannedContact(packet())
    expect(c.name).toBe("alice")
    expect(c.tag).toBe("alice")
    expect(c.address).toBe(SHARER_L2)
    expect(c.provenance).toBe("qr-scan")
    expect(navigateIdFor(c)).toBe("alice")
  })

  it("without a packet tag the contact is tag-less — and therefore inert for payments", () => {
    const c = buildScannedContact(packet({ tag: undefined }))
    expect(c.name).toBe(SHARER_OWNER)
    expect(c.tag).toBeUndefined()
    expect(navigateIdFor(c)).toBe(SHARER_L2)
  })
})

describe("runQRHandshakeScan over the contact book: a sender the wallet added from a transfer", () => {
  const store = () => createContacts({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  const book = async (contacts: ReturnType<typeof store>) =>
    (await contacts.all()).map(({ id, ...contact }) => (void id, contact))

  it("is approved by scanning their QR", async () => {
    const contacts = store()
    await contacts.addEntry({ name: "alice", tag: "alice", address: SHARER_L2, autoAdded: true })
    const { deps } = makeDeps({ mergeContact: (entry) => contacts.mergeContact(entry) })
    expect((await runQRHandshakeScan(CONNECT_LINK, deps)).kind).toBe("handshake")
    expect(await book(contacts)).toEqual([{ name: "alice", tag: "alice", address: SHARER_L2 }])
  })

  it.each([
    ["an unverified", { status: "notFound" as const }],
    [
      "a verified",
      { status: "resolved" as const, l2Address: SHARER_L2, bootstrapOwner: SHARER_OWNER },
    ],
  ])(
    "stays unapproved, and the scan reports a conflict, when %s QR at their address carries another tag",
    async (_, record) => {
      const contacts = store()
      const fromTransfer = { name: "old-tag", tag: "old-tag", address: SHARER_L2, autoAdded: true }
      await contacts.addEntry(fromTransfer)
      const { deps } = makeDeps({
        verifyTag: async () => record,
        mergeContact: (entry) => contacts.mergeContact(entry),
      })
      expect(await runQRHandshakeScan(CONNECT_LINK, deps)).toEqual({
        kind: "conflict",
        contact: expect.objectContaining(fromTransfer),
      })
      expect(await book(contacts)).toEqual([fromTransfer])
    },
  )
})
