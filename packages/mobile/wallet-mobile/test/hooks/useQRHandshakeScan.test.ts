import { describe, expect, it, vi } from "vitest"
import type { HandshakeConnectPayload } from "@obsidion/sdk"
import {
  runQRHandshakeScan,
  withReentrancyGuard,
  buildScannedContact,
  navigateIdFor,
  isSupportedConnectVersion,
  mapResolveError,
  matchesRegistry,
  ERR_CODE_USED,
  ERR_INVALID,
  ERR_TAG_MISMATCH,
  ERR_SCAN_IN_FLIGHT,
  type QRHandshakeScanDeps,
  type ReentrancyGuard,
} from "../../src/hooks/useQRHandshakeScan.core"

/**
 * Unit 8 scanner-flow test (plan:
 * docs/plans/2026-06-05-001-feat-qr-contact-handshake-plan.md). The pure
 * `runQRHandshakeScan` core is the natural seam: it composes the injected
 * resolve + add + connect-back collaborators and emits a discriminated
 * result the React layer navigates on.
 */

const CONNECT_BACK_VERSION = 1
const FIXED_UUID = "deadbeefcafef00d0011223344556677"
const SHARER_XMTP = "0xSHARER0000000000000000000000000000000001"
const SHARER_L2 = "0xL2SHARER"
const HANDLE = "0123456789abcdef0123456789abcdef"
const KEY = "Zm9vYmFyYmF6cXV4" // base64url-shaped token (no `.`)

// A well-formed handshake link the scanner emits as the raw QR string.
const CONNECT_LINK = `alice.zk.money/connect#${HANDLE}.${KEY}`
// A legacy bare-tag link the OLD `openTag` path handles.
const BARE_TAG_LINK = "https://bob.zk.money"

function payload(overrides: Partial<HandshakeConnectPayload> = {}): HandshakeConnectPayload {
  return {
    version: "1.0:testnet",
    xmtpHandle: SHARER_XMTP,
    uuid: FIXED_UUID,
    l2Address: SHARER_L2,
    ...overrides,
  }
}

function makeDeps(overrides: Partial<QRHandshakeScanDeps> = {}): {
  deps: QRHandshakeScanDeps
  resolve: ReturnType<typeof vi.fn>
  addOrMergeContact: ReturnType<typeof vi.fn>
  sendConnectBack: ReturnType<typeof vi.fn>
} {
  const resolve = vi.fn(async () => payload())
  const addOrMergeContact = vi.fn(async (entry) => entry)
  const sendConnectBack = vi.fn(async () => ({ ok: true, messageId: "m1" }))

  const deps: QRHandshakeScanDeps = {
    resolve: resolve as unknown as QRHandshakeScanDeps["resolve"],
    addOrMergeContact: addOrMergeContact as unknown as QRHandshakeScanDeps["addOrMergeContact"],
    sendConnectBack: sendConnectBack as unknown as QRHandshakeScanDeps["sendConnectBack"],
    connectBackVersion: CONNECT_BACK_VERSION,
    ownXmtpHandle: "0xME0000000000000000000000000000000000aaaa",
    ownL2Address: "0xL2ME",
    log: () => {},
    ...overrides,
  }
  return { deps, resolve, addOrMergeContact, sendConnectBack }
}

// `sendConnectBack` is fire-and-forget (kicked off with `void` inside the
// core), so a microtask flush lets its mock settle before we assert on it.
const flush = () => new Promise((r) => setTimeout(r, 0))

describe("runQRHandshakeScan (Unit 8 scanner flow)", () => {
  it("happy: scan → resolve connect → add sharer → exactly one connect-back with the UUID → navigate", async () => {
    const { deps, resolve, addOrMergeContact, sendConnectBack } = makeDeps()

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith(HANDLE, KEY)

    // Sharer added with qr-scan provenance, link name → tag + display name.
    expect(addOrMergeContact).toHaveBeenCalledTimes(1)
    expect(addOrMergeContact).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "alice",
        tag: "alice",
        address: SHARER_L2,
        addressKind: "aztec-l2",
        provenance: "qr-scan",
      }),
    )

    // Exactly one connect-back, carrying the redeemed UUID + version.
    expect(sendConnectBack).toHaveBeenCalledTimes(1)
    expect(sendConnectBack).toHaveBeenCalledWith(SHARER_XMTP, {
      version: CONNECT_BACK_VERSION,
      uuid: FIXED_UUID,
    })

    // Terminal result tells the caller to navigate to the new contact's chat.
    expect(result.kind).toBe("handshake")
    if (result.kind === "handshake") {
      expect(result.navigateId).toBe("alice")
    }
  })

  it("logs the added contact's info on a successful scan", async () => {
    const log = vi.fn()
    const { deps } = makeDeps({ log })

    await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(log).toHaveBeenCalledWith(
      "[useQRHandshakeScan] added contact from QR scan",
      expect.objectContaining({
        name: "alice",
        tag: "alice",
        address: SHARER_L2,
        addressKind: "aztec-l2",
        provenance: "qr-scan",
        sharerXmtpHandle: SHARER_XMTP,
        uuid: FIXED_UUID,
      }),
    )
  })

  it("registry: tag resolves and claims MATCH → contact verified:true, connect-back sent", async () => {
    const verifyTag = vi.fn(async () => ({ l2Address: SHARER_L2, xmtpAddress: SHARER_XMTP }))
    const { deps, addOrMergeContact, sendConnectBack } = makeDeps({ verifyTag })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(verifyTag).toHaveBeenCalledWith("alice")
    expect(addOrMergeContact).toHaveBeenCalledWith(
      expect.objectContaining({ tag: "alice", verified: true }),
    )
    expect(sendConnectBack).toHaveBeenCalledTimes(1)
    expect(result.kind).toBe("handshake")
  })

  it("registry: tag resolves but L2 address MISMATCHES → reject, no add, no connect-back", async () => {
    const verifyTag = vi.fn(async () => ({ l2Address: "0xNOTTHESHARER", xmtpAddress: SHARER_XMTP }))
    const { deps, addOrMergeContact, sendConnectBack } = makeDeps({ verifyTag })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(result).toEqual({ kind: "error", message: ERR_TAG_MISMATCH })
    expect(addOrMergeContact).not.toHaveBeenCalled()
    expect(sendConnectBack).not.toHaveBeenCalled()
  })

  it("registry: tag resolves but XMTP handle MISMATCHES → reject, no add, no connect-back", async () => {
    const verifyTag = vi.fn(async () => ({ l2Address: SHARER_L2, xmtpAddress: "0ximposter" }))
    const { deps, addOrMergeContact, sendConnectBack } = makeDeps({ verifyTag })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(result).toEqual({ kind: "error", message: ERR_TAG_MISMATCH })
    expect(addOrMergeContact).not.toHaveBeenCalled()
    expect(sendConnectBack).not.toHaveBeenCalled()
  })

  it("registry: tag NOT registered (null = non-discoverable) → add verified:false, connect-back sent", async () => {
    const verifyTag = vi.fn(async () => null)
    const { deps, addOrMergeContact, sendConnectBack } = makeDeps({ verifyTag })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(verifyTag).toHaveBeenCalledWith("alice")
    expect(addOrMergeContact).toHaveBeenCalledWith(expect.objectContaining({ verified: false }))
    expect(sendConnectBack).toHaveBeenCalledTimes(1)
    expect(result.kind).toBe("handshake")
  })

  it("registry: transient failure (verifyTag throws) → FAIL OPEN, add verified:false, connect-back sent", async () => {
    const verifyTag = vi.fn(async () => {
      throw new Error("ens-gateway /resolve-l2 failed (503)")
    })
    const { deps, addOrMergeContact, sendConnectBack } = makeDeps({ verifyTag })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(addOrMergeContact).toHaveBeenCalledWith(expect.objectContaining({ verified: false }))
    expect(sendConnectBack).toHaveBeenCalledTimes(1)
    expect(result.kind).toBe("handshake")
  })

  it("registry: name-less link → verify skipped (verifyTag not called), add verified:false", async () => {
    const verifyTag = vi.fn(async () => ({ l2Address: SHARER_L2, xmtpAddress: SHARER_XMTP }))
    const { deps, addOrMergeContact, sendConnectBack } = makeDeps({ verifyTag })
    const namelessLink = `zk.money/connect#${HANDLE}.${KEY}`

    const result = await runQRHandshakeScan(namelessLink, deps)
    await flush()

    expect(verifyTag).not.toHaveBeenCalled()
    expect(addOrMergeContact).toHaveBeenCalledWith(expect.objectContaining({ verified: false }))
    expect(sendConnectBack).toHaveBeenCalledTimes(1)
    expect(result.kind).toBe("handshake")
  })

  it("matchesRegistry: agreeing l2 + xmtp → match; either contradiction → mismatch; no overlap → indeterminate", () => {
    expect(matchesRegistry(payload(), { l2Address: SHARER_L2, xmtpAddress: SHARER_XMTP })).toBe(
      "match",
    )
    // Case-insensitive agreement still matches.
    expect(
      matchesRegistry(payload(), {
        l2Address: SHARER_L2.toUpperCase(),
        xmtpAddress: SHARER_XMTP.toUpperCase(),
      }),
    ).toBe("match")
    expect(matchesRegistry(payload(), { l2Address: "0xwrong" })).toBe("mismatch")
    expect(matchesRegistry(payload(), { xmtpAddress: "0xwrong" })).toBe("mismatch")
    // Record carries no comparable field → can't confirm, but nothing contradicted.
    expect(matchesRegistry(payload(), {})).toBe("indeterminate")
  })

  it("edge: sharer already a contact → no-op add, connect-back still sent", async () => {
    // `addOrMergeContact` is idempotent in ContactStorage — it returns the
    // existing entry. The core treats that exactly like a fresh add.
    const existing = buildScannedContact(payload(), "alice")
    const addOrMergeContact = vi.fn(async () => existing)
    const { deps, sendConnectBack } = makeDeps({
      addOrMergeContact: addOrMergeContact as unknown as QRHandshakeScanDeps["addOrMergeContact"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(addOrMergeContact).toHaveBeenCalledTimes(1)
    expect(sendConnectBack).toHaveBeenCalledTimes(1)
    expect(result.kind).toBe("handshake")
  })

  it("edge: dup-tag sharer (addOrMergeContact merges to an existing row) → handshake result, connect-back still sent", async () => {
    // With the idempotent ContactStorage fix, a NEW address whose tag collides
    // with an existing contact no longer throws — addOrMergeContact returns the
    // existing row. The scanner core must treat that as a normal handshake (not
    // an error) and still fire the connect-back.
    const existing = buildScannedContact(payload(), "alice")
    const addOrMergeContact = vi.fn(async () => existing)
    const { deps, sendConnectBack } = makeDeps({
      addOrMergeContact: addOrMergeContact as unknown as QRHandshakeScanDeps["addOrMergeContact"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(addOrMergeContact).toHaveBeenCalledTimes(1)
    expect(result.kind).toBe("handshake")
    expect(sendConnectBack).toHaveBeenCalledTimes(1)
    expect(sendConnectBack).toHaveBeenCalledWith(SHARER_XMTP, {
      version: CONNECT_BACK_VERSION,
      uuid: FIXED_UUID,
    })
  })

  it("edge: self-scan (own xmtp handle) → ignored (no add, no connect-back)", async () => {
    const { deps, addOrMergeContact, sendConnectBack } = makeDeps({
      resolve: (async () =>
        payload({ xmtpHandle: "0xME0000000000000000000000000000000000AAAA" })) as unknown as QRHandshakeScanDeps["resolve"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(result.kind).toBe("self-scan")
    expect(addOrMergeContact).not.toHaveBeenCalled()
    expect(sendConnectBack).not.toHaveBeenCalled()
  })

  it("edge: self-scan (own L2 address) → ignored", async () => {
    const { deps, addOrMergeContact, sendConnectBack } = makeDeps({
      resolve: (async () =>
        payload({ xmtpHandle: SHARER_XMTP, l2Address: "0xL2ME" })) as unknown as QRHandshakeScanDeps["resolve"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(result.kind).toBe("self-scan")
    expect(addOrMergeContact).not.toHaveBeenCalled()
    expect(sendConnectBack).not.toHaveBeenCalled()
  })

  it("error: connect 404 (revoked / already used) → graceful error, no partial contact, no connect-back", async () => {
    const resolve = vi.fn(async () => {
      throw new Error("Failed to fetch connect: 404 Not Found")
    })
    const { deps, addOrMergeContact, sendConnectBack } = makeDeps({
      resolve: resolve as unknown as QRHandshakeScanDeps["resolve"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(result).toEqual({ kind: "error", message: ERR_CODE_USED })
    expect(addOrMergeContact).not.toHaveBeenCalled()
    expect(sendConnectBack).not.toHaveBeenCalled()
  })

  it("error: decrypt / MAC failure → 'Invalid QR code', no partial contact, no connect-back", async () => {
    const resolve = vi.fn(async () => {
      throw new Error("Handshake connect authentication failed")
    })
    const { deps, addOrMergeContact, sendConnectBack } = makeDeps({
      resolve: resolve as unknown as QRHandshakeScanDeps["resolve"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(result).toEqual({ kind: "error", message: ERR_INVALID })
    expect(addOrMergeContact).not.toHaveBeenCalled()
    expect(sendConnectBack).not.toHaveBeenCalled()
  })

  it("error: unknown connect version → rejected as Invalid QR, no add, no connect-back (R2/R11)", async () => {
    const { deps, addOrMergeContact, sendConnectBack } = makeDeps({
      resolve: (async () =>
        payload({ version: "9.9:testnet" })) as unknown as QRHandshakeScanDeps["resolve"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(result).toEqual({ kind: "error", message: ERR_INVALID })
    expect(addOrMergeContact).not.toHaveBeenCalled()
    expect(sendConnectBack).not.toHaveBeenCalled()
  })

  it("integration: a /connect# scan does NOT trigger the bare-tag path (exactly one resolve/add, no double-fire)", async () => {
    const { deps, resolve, addOrMergeContact } = makeDeps()

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    // The connect path ran exactly once...
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(addOrMergeContact).toHaveBeenCalledTimes(1)
    // ...and the result is NOT a bare-tag fallback — so the caller never
    // routes the same scan through the legacy `openTag` add.
    expect(result.kind).toBe("handshake")
    expect(result.kind).not.toBe("not-a-connect")
  })

  it("fallback: a bare-tag link is NOT a connect → falls back to the legacy openTag path (no resolve)", async () => {
    const { deps, resolve, addOrMergeContact, sendConnectBack } = makeDeps()

    const result = await runQRHandshakeScan(BARE_TAG_LINK, deps)
    await flush()

    expect(resolve).not.toHaveBeenCalled()
    expect(addOrMergeContact).not.toHaveBeenCalled()
    expect(sendConnectBack).not.toHaveBeenCalled()
    expect(result).toEqual({ kind: "not-a-connect", bareTag: "bob" })
  })

  it("fire-and-forget: a recipient-not-reachable connect-back still yields a handshake result", async () => {
    const sendConnectBack = vi.fn(async () => ({
      ok: false,
      reason: "recipient-not-reachable",
    }))
    const { deps } = makeDeps({
      sendConnectBack: sendConnectBack as unknown as QRHandshakeScanDeps["sendConnectBack"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(sendConnectBack).toHaveBeenCalledTimes(1)
    expect(result.kind).toBe("handshake")
  })

  it("fire-and-forget: a rejected connect-back does NOT error the flow", async () => {
    const sendConnectBack = vi.fn(async () => {
      throw new Error("network blip mid-send")
    })
    const { deps } = makeDeps({
      sendConnectBack: sendConnectBack as unknown as QRHandshakeScanDeps["sendConnectBack"],
    })

    const result = await runQRHandshakeScan(CONNECT_LINK, deps)
    await flush()

    expect(result.kind).toBe("handshake")
  })

  it("name-less link: display name + address fall back to the xmtp handle, no tag", async () => {
    const { deps, addOrMergeContact } = makeDeps({
      resolve: (async () =>
        payload({ l2Address: undefined })) as unknown as QRHandshakeScanDeps["resolve"],
    })

    // A name-less /connect link (v5 forward-compat shape).
    const result = await runQRHandshakeScan(`zk.money/connect#${HANDLE}.${KEY}`, deps)
    await flush()

    expect(addOrMergeContact).toHaveBeenCalledWith(
      expect.objectContaining({
        name: SHARER_XMTP,
        address: SHARER_XMTP,
        provenance: "qr-scan",
      }),
    )
    expect(result.kind).toBe("handshake")
    if (result.kind === "handshake") {
      // No tag → navigate by address.
      expect(result.navigateId).toBe(SHARER_XMTP)
    }
  })
})

describe("withReentrancyGuard (Fix 5 — synchronous same-tick double-fire guard)", () => {
  it("two concurrent scans in the same tick → only ONE handshake runs", async () => {
    // Simulate the camera firing onScanResult twice before any re-render: both
    // calls are launched in the same event-loop turn, racing on the guard.
    const { deps, resolve, addOrMergeContact, sendConnectBack } = makeDeps()
    const guard: ReentrancyGuard = { inFlight: false }

    const body = () => runQRHandshakeScan(CONNECT_LINK, deps)

    const [a, b] = await Promise.all([
      withReentrancyGuard(guard, body),
      withReentrancyGuard(guard, body),
    ])
    await flush()

    // Exactly one full handshake: one resolve, one add, one connect-back.
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(addOrMergeContact).toHaveBeenCalledTimes(1)
    expect(sendConnectBack).toHaveBeenCalledTimes(1)

    // One real handshake result; the other short-circuits to the in-flight err.
    const kinds = [a.kind, b.kind].sort()
    expect(kinds).toEqual(["error", "handshake"])
    const shorted = [a, b].find((r) => r.kind === "error")!
    expect(shorted).toEqual({ kind: "error", message: ERR_SCAN_IN_FLIGHT })

    // Guard resets after the in-flight call settles, so a later scan runs.
    expect(guard.inFlight).toBe(false)
  })

  it("sequential scans (guard reset between) both run", async () => {
    const { deps, resolve } = makeDeps()
    const guard: ReentrancyGuard = { inFlight: false }
    const body = () => runQRHandshakeScan(CONNECT_LINK, deps)

    await withReentrancyGuard(guard, body)
    await withReentrancyGuard(guard, body)
    await flush()

    expect(resolve).toHaveBeenCalledTimes(2)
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

describe("mapResolveError", () => {
  it("maps a 404 to the already-used copy", () => {
    expect(mapResolveError(new Error("Failed to fetch connect: 404 Not Found"))).toBe(ERR_CODE_USED)
  })
  it("maps everything else to Invalid QR code", () => {
    expect(mapResolveError(new Error("Handshake connect authentication failed"))).toBe(ERR_INVALID)
    expect(mapResolveError(new Error("Handshake connect too short"))).toBe(ERR_INVALID)
  })
})

describe("buildScannedContact / navigateIdFor", () => {
  it("uses the link name as both display name and tag (lowercased)", () => {
    const c = buildScannedContact(payload(), "Alice")
    expect(c.name).toBe("alice")
    expect(c.tag).toBe("alice")
    expect(c.address).toBe(SHARER_L2)
    expect(c.provenance).toBe("qr-scan")
    expect(navigateIdFor(c)).toBe("alice")
  })
})
