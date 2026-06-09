import { describe, expect, it, vi } from "vitest"
import type { CreatedConnect, HandshakeConnectPayload } from "@obsidion/sdk"
import type { Address } from "viem"
import {
  freshUuid,
  mintQRHandshakeShare,
  type MintQRHandshakeShareDeps,
} from "../../src/hooks/useQRHandshakeShare.core"

/**
 * Unit 7 generate-flow test (plan:
 * docs/plans/2026-06-05-001-feat-qr-contact-handshake-plan.md). The pure
 * `mintQRHandshakeShare` core is the natural seam: it composes the injected
 * connect-create + local-record collaborators and emits the QR payload.
 */

const FIXED_NOW = 1_717_000_000_000
const FIXED_UUID = "deadbeefcafef00d0011223344556677"

const CREATED: CreatedConnect = {
  handle: "0123456789abcdef0123456789abcdef",
  key: "Zm9vYmFyYmF6cXV4", // base64url-shaped token (no `.`)
  deletionKey: "fedcba9876543210fedcba9876543210",
}

function makeDeps(overrides: Partial<MintQRHandshakeShareDeps> = {}): {
  deps: MintQRHandshakeShareDeps
  create: ReturnType<typeof vi.fn>
  record: ReturnType<typeof vi.fn>
  capturedPayload: { value: HandshakeConnectPayload | null }
} {
  const capturedPayload: { value: HandshakeConnectPayload | null } = { value: null }
  const create = vi.fn(async (payload: HandshakeConnectPayload) => {
    capturedPayload.value = payload
    return CREATED
  })
  const record = vi.fn(async () => {})

  const deps: MintQRHandshakeShareDeps = {
    name: "alice",
    ownXmtpHandle: "0xabc0000000000000000000000000000000000001" as Address,
    chain: "testnet",
    l2Address: "0xL2ADDRESS",
    uuid: () => FIXED_UUID,
    now: () => FIXED_NOW,
    create: create as unknown as MintQRHandshakeShareDeps["create"],
    record: record as unknown as MintQRHandshakeShareDeps["record"],
    ...overrides,
  }
  return { deps, create, record, capturedPayload }
}

describe("mintQRHandshakeShare (Unit 7 generate flow)", () => {
  it("happy: uploads a connect, records uuid→{handle,deletionKey}, returns {name}.zk.money/connect#handle.key with time", async () => {
    const { deps, create, record, capturedPayload } = makeDeps()

    const link = await mintQRHandshakeShare(deps)

    // Payload carries version (format:chain), own handle, fresh uuid, time, l2.
    expect(capturedPayload.value).toMatchObject({
      version: "1.0:testnet",
      xmtpHandle: deps.ownXmtpHandle,
      uuid: FIXED_UUID,
      time: FIXED_NOW,
      l2Address: "0xL2ADDRESS",
    })
    expect(typeof capturedPayload.value?.time).toBe("number")

    // Local record only after upload, keyed by the per-share uuid.
    expect(create).toHaveBeenCalledTimes(1)
    expect(record).toHaveBeenCalledTimes(1)
    expect(record).toHaveBeenCalledWith(FIXED_UUID, CREATED.handle, CREATED.deletionKey)

    // QR payload is the connect link.
    expect(link).toBe(`alice.zk.money/connect#${CREATED.handle}.${CREATED.key}`)
  })

  it("error: upload failure → throws and never records a dangling local entry", async () => {
    const create = vi.fn(async () => {
      throw new Error("network down")
    })
    const record = vi.fn(async () => {})
    const { deps } = makeDeps({
      create: create as unknown as MintQRHandshakeShareDeps["create"],
      record: record as unknown as MintQRHandshakeShareDeps["record"],
    })

    await expect(mintQRHandshakeShare(deps)).rejects.toThrow("network down")

    // No local record written when the upload fails — no orphaned live entry.
    expect(record).not.toHaveBeenCalled()
  })

  it("edge: name-less owner → connect link collapses host to zk.money", async () => {
    const { deps } = makeDeps({ name: undefined })
    const link = await mintQRHandshakeShare(deps)
    expect(link).toBe(`zk.money/connect#${CREATED.handle}.${CREATED.key}`)
  })

  it("edge: omits optional address fields when not provided", async () => {
    const { deps, capturedPayload } = makeDeps({ l2Address: undefined })
    await mintQRHandshakeShare(deps)
    expect(capturedPayload.value).not.toHaveProperty("l2Address")
    expect(capturedPayload.value).not.toHaveProperty("stealthAddress")
  })
})

describe("freshUuid", () => {
  it("returns a 32-char hex string and is fresh per call", () => {
    const a = freshUuid()
    const b = freshUuid()
    expect(a).toMatch(/^[0-9a-f]{32}$/)
    expect(b).toMatch(/^[0-9a-f]{32}$/)
    expect(a).not.toBe(b)
  })
})
