import { WalletError } from "@obsidion/core/errors"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  createRequestLinks,
  encodeRequestInline,
  MISMATCH_REASON_TIMEOUT_MS,
  type RegistryTagResolution,
  type RequestInlinePacket,
  type RequestLinksDeps,
} from "../../src/index.js"

const NOW = 1_800_000_000_000
const ROLLUP = "0xrollup"
const L2_TOKEN = `0x${"1b".repeat(32)}`
const FIELD_ID = `0x${"0a".repeat(32)}`
const CODE_ID = `0x${"00".repeat(16)}${"0b".repeat(16)}`
/** Ada's L2 address when she asked, and after a backup passkey moved her account. */
const ADA = `0x${"2c".repeat(32)}`
const ADA_MOVED = `0x${"3d".repeat(32)}`
const ACCOUNT = `0x${"4e".repeat(20)}`

const link = (over: Partial<RequestInlinePacket> = {}) =>
  encodeRequestInline({
    requestId: FIELD_ID,
    requesterTag: "ada",
    requesterAddress: ADA,
    amountAtomic: 12_500_000n,
    tokenAddress: L2_TOKEN,
    tokenDecimals: 6,
    networkId: ROLLUP,
    note: "lunch",
    expiresAt: NOW + 60_000,
    ...over,
  })

const at = (l2Address: string): RegistryTagResolution => ({
  status: "resolved",
  account: ACCOUNT,
  l2Address,
  rollupId: "1",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: `0x${"5f".repeat(20)}`,
})

/** The service over a registry that names `resolution` for every tag, and the tags it was asked. */
function links(resolution: RegistryTagResolution = at(ADA), over: Partial<RequestLinksDeps> = {}) {
  const asked: string[] = []
  const service = createRequestLinks({
    rollupAddress: ROLLUP,
    l2Token: L2_TOKEN,
    resolveTag: (tag) => (asked.push(tag), Promise.resolve(resolution)),
    addressHistory: () => Promise.resolve([ADA, ADA_MOVED]),
    ...over,
  })
  return { service, asked }
}

afterEach(() => {
  vi.useRealTimers()
})

describe("createRequestLinks", () => {
  it("opens a link's request once its tag still names the account it pins", async () => {
    const { service, asked } = links()
    expect(await service.open({ fragment: link() }, NOW)).toEqual({
      request: {
        packet: expect.objectContaining({
          requestId: FIELD_ID,
          requesterTag: "ada",
          requesterAddress: ADA,
          amountAtomic: 12_500_000n,
          note: "lunch",
        }),
        standing: false,
      },
    })
    expect(asked).toEqual(["ada"])
  })

  it("opens a bare pay page as a standing request for any amount, once its payee is reachable", async () => {
    const { service } = links()
    expect(await service.open({ tag: "Ada" }, NOW)).toEqual({
      request: {
        packet: expect.objectContaining({ requesterTag: "ada", amountAtomic: 0n }),
        standing: true,
      },
    })
  })

  it("checks a Receive code's pin against the first bytes of the address its tag names", async () => {
    const code = link({ compact: true, requestId: CODE_ID, networkId: "", tokenAddress: undefined })
    expect(await links().service.open({ tag: "ada", fragment: code }, NOW)).toMatchObject({
      request: { packet: { requesterPin: ADA.slice(0, 18) } },
    })
    expect(await links(at(ADA_MOVED)).service.open({ fragment: code }, NOW)).toEqual({
      problem: "requesterMoved",
    })
  })

  it.each([
    ["a fragment that does not decode", { fragment: "not-a-request" }],
    ["a pay page whose fragment asks for another payee", { tag: "bob", fragment: link() }],
    ["a pay page whose tag no wallet can hold", { tag: "bad tag!" }],
  ])("refuses %s as unreadable, and reads no registry", async (_, parts) => {
    const { service, asked } = links()
    expect(await service.open(parts, NOW)).toEqual({ problem: "unreadable" })
    expect(asked).toEqual([])
  })

  it.each([
    ["expired", link({ expiresAt: NOW - 1 })],
    ["wrongNetwork", link({ networkId: "0xother" })],
    ["wrongToken", link({ tokenAddress: `0x${"1c".repeat(32)}` })],
  ])("refuses a link as %s before it reads the registry", async (problem, fragment) => {
    const { service, asked } = links()
    expect(await service.open({ fragment }, NOW)).toEqual({ problem })
    expect(asked).toEqual([])
  })

  it.each([
    ["unknownPayee", { status: "notFound" } as const],
    ["notUpgraded", { status: "staleRollup" } as const],
  ])("refuses a link and a pay page as %s", async (problem, resolution) => {
    const { service } = links(resolution)
    expect(await service.open({ fragment: link() }, NOW)).toEqual({ problem })
    expect(await service.open({ tag: "ada" }, NOW)).toEqual({ problem })
  })

  it("refuses a link whose tag moved to the requester's new address as requesterMoved", async () => {
    expect(await links(at(ADA_MOVED)).service.open({ fragment: link() }, NOW)).toEqual({
      problem: "requesterMoved",
    })
  })

  it("refuses a link whose tag now names an account that never held the pin as requesterChanged", async () => {
    const { service } = links(at(ADA_MOVED), {
      addressHistory: () => Promise.resolve([ADA_MOVED]),
    })
    expect(await service.open({ fragment: link() }, NOW)).toEqual({ problem: "requesterChanged" })
  })

  it("still refuses a mismatch whose history can't be read, as requesterMismatch", async () => {
    const { service } = links(at(ADA_MOVED), {
      addressHistory: () => Promise.reject(new Error("archive state unavailable")),
    })
    expect(await service.open({ fragment: link() }, NOW)).toEqual({ problem: "requesterMismatch" })
  })

  it("stops waiting on a slow history and refuses as requesterMismatch", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { service } = links(at(ADA_MOVED), { addressHistory: () => new Promise(() => {}) })
    const opened = service.open({ fragment: link() }, NOW)
    await vi.advanceTimersByTimeAsync(MISMATCH_REASON_TIMEOUT_MS)
    expect(await opened).toEqual({ problem: "requesterMismatch" })
  })

  it("rejects with contact.unavailable when the payee's record can't be read", async () => {
    const { service } = links(at(ADA), {
      resolveTag: () => Promise.reject(new Error("rpc down")),
    })
    const opening = service.open({ fragment: link() }, NOW)
    await expect(opening).rejects.toBeInstanceOf(WalletError)
    await expect(opening).rejects.toMatchObject({ code: "contact.unavailable" })
  })
})
