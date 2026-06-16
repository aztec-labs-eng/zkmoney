import { describe, expect, it, vi } from "vitest"
import { decodeInline } from "@obsidion/front-core"
import type { Address } from "viem"
import {
  freshUuid,
  mintQRHandshakeShare,
  type MintQRHandshakeShareDeps,
} from "../../src/hooks/useQRHandshakeShare.core"
import { parseConnectLink } from "../../src/utils/qrPayload"

/**
 * Serverless generate-flow test. The pure `mintQRHandshakeShare` core builds
 * the inline packet, records the per-share uuid, and emits the QR link — no
 * network. We round-trip the emitted packet through the real front-core codec
 * to assert its contents.
 */

const FIXED_NOW = 1_717_000_000_000
const FIXED_UUID = "deadbeefcafef00d0011223344556677"
const XMTP = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed"
const L2 = "0x0c1d2e3f405162738495a6b7c8d9eafb0c1d2e3f405162738495a6b7c8d9eafb"

function makeDeps(overrides: Partial<MintQRHandshakeShareDeps> = {}): {
  deps: MintQRHandshakeShareDeps
  record: ReturnType<typeof vi.fn>
} {
  const record = vi.fn(async () => {})

  const deps: MintQRHandshakeShareDeps = {
    name: "alice",
    ownXmtpHandle: XMTP as Address,
    chain: "testnet",
    l2Address: L2,
    uuid: () => FIXED_UUID,
    now: () => FIXED_NOW,
    record: record as unknown as MintQRHandshakeShareDeps["record"],
    ...overrides,
  }
  return { deps, record }
}

describe("mintQRHandshakeShare (serverless generate flow)", () => {
  it("happy: builds an inline link offline, records the uuid, packet carries identity", async () => {
    const { deps, record } = makeDeps()

    const link = await mintQRHandshakeShare(deps)

    // The link is the inline form with the packet in the fragment.
    const parsed = parseConnectLink(link)
    expect(parsed).not.toBeNull()
    expect(parsed!.name).toBe("alice")

    // Round-trip the packet through the real codec.
    const packet = decodeInline(parsed!.packet)
    expect(packet).toMatchObject({
      version: "1.0:testnet",
      kind: "handshake",
      xmtpHandle: XMTP,
      uuid: FIXED_UUID,
      time: FIXED_NOW,
      l2Address: L2,
    })

    // Local record keyed by the per-share uuid (no handle/deletionKey args).
    expect(record).toHaveBeenCalledTimes(1)
    expect(record).toHaveBeenCalledWith(FIXED_UUID)
  })

  it("error: a malformed packet (bad address) throws and never records a dangling entry", async () => {
    const record = vi.fn(async () => {})
    const { deps } = makeDeps({
      ownXmtpHandle: "0xnot-an-address" as Address,
      record: record as unknown as MintQRHandshakeShareDeps["record"],
    })

    await expect(mintQRHandshakeShare(deps)).rejects.toThrow()
    expect(record).not.toHaveBeenCalled()
  })

  it("edge: name-less owner → link collapses host to zk.money", async () => {
    const { deps } = makeDeps({ name: undefined })
    const link = await mintQRHandshakeShare(deps)
    expect(link.startsWith("zk.money/connect#")).toBe(true)
    expect(parseConnectLink(link)?.name).toBeUndefined()
  })

  it("edge: omits optional address fields when not provided", async () => {
    const { deps } = makeDeps({ l2Address: undefined })
    const link = await mintQRHandshakeShare(deps)
    const packet = decodeInline(parseConnectLink(link)!.packet)
    expect(packet).not.toHaveProperty("l2Address")
    expect(packet).not.toHaveProperty("stealthAddress")
  })

  it("edge: re-minting yields a fresh uuid per show (single-use intent)", async () => {
    let n = 0
    const { deps, record } = makeDeps({ uuid: () => `${"00".repeat(15)}0${n++}` })
    await mintQRHandshakeShare(deps)
    await mintQRHandshakeShare(deps)
    expect(record).toHaveBeenCalledTimes(2)
    expect(record.mock.calls[0][0]).not.toBe(record.mock.calls[1][0])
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
