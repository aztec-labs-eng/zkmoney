// @vitest-environment node
import { describe, expect, it, vi, type Mock } from "vitest"
import {
  newPotInviteRow,
  sendPotInvites,
  sharePotWithMembers,
  type PotInviteDeps,
  type PotXmtpDeps,
} from "../../../../src/features/paylink/splitShare"

const members = [
  { tag: "alice", name: "Alice", address: "0xa" },
  { tag: "bob", name: "Bob", address: "0xb" },
]

function makeDeps(announce?: Mock) {
  const announceMock = announce ?? vi.fn(async () => ({ status: "sent", messageId: "m" }))
  const addIfAbsent = vi.fn(async (_row: unknown) => ({ inserted: true }))
  const deps: PotInviteDeps = {
    broadcaster: { announce: announceMock } as unknown as PotInviteDeps["broadcaster"],
    sendOrQueue: async (_ref, tags) => tags.map((tag) => ({ tag, delivered: false })),
    resolveXmtpAddress: async (tag: string) => `xmtp-${tag}`,
    requesterTag: "creator",
    networkId: "aztec-sandbox",
    token: { address: "0xt", symbol: "zkUSD", decimals: 6 },
    store: { addIfAbsent },
  }
  return { deps, announceMock, addIfAbsent }
}

describe("sendPotInvites", () => {
  it("persists one outgoing invite row per member and announces with the invite marker", async () => {
    const { deps, announceMock, addIfAbsent } = makeDeps()
    const outcomes = await sendPotInvites("d1", members, 3, deps)
    expect(outcomes).toEqual([
      { tag: "alice", name: "Alice", delivered: true },
      { tag: "bob", name: "Bob", delivered: true },
    ])
    expect(addIfAbsent).toHaveBeenCalledTimes(2)
    expect(addIfAbsent.mock.calls[0]![0]).toMatchObject({
      id: "pot-invite-d1-alice",
      contactTag: "alice",
      direction: "outgoing",
      status: "pending",
      invite: "split-pot",
      amountAtomic: "0",
    })
    expect(announceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "pot-invite-d1-alice",
        invite: "split-pot",
        amountAtomic: "0",
        recipientXmtpAddress: "xmtp-alice",
      }),
    )
  })

  it("marks a member undelivered when the announce is skipped, without blocking the rest", async () => {
    const announce = vi
      .fn()
      .mockResolvedValueOnce({ status: "skipped", reason: "no-xmtp-address" })
      .mockResolvedValueOnce({ status: "sent", messageId: "m" })
    const { deps } = makeDeps(announce)
    const outcomes = await sendPotInvites("d1", members, 3, deps)
    expect(outcomes.map((o) => o.delivered)).toEqual([false, true])
  })

  it("still persists rows with no broadcaster", async () => {
    const { deps, addIfAbsent } = makeDeps()
    const outcomes = await sendPotInvites("d1", members, 3, { ...deps, broadcaster: null })
    expect(outcomes.every((o) => !o.delivered)).toBe(true)
    expect(addIfAbsent).toHaveBeenCalledTimes(2)
  })

  it("names the unresolvable member rather than reporting a generic failure", async () => {
    const { deps, announceMock } = makeDeps()
    const outcomes = await sendPotInvites("d1", members, 3, {
      ...deps,
      resolveXmtpAddress: async (tag: string) => (tag === "alice" ? null : `xmtp-${tag}`),
    })
    expect(outcomes[0]).toEqual({
      tag: "alice",
      name: "Alice",
      delivered: false,
      reason: "unreachable",
    })
    expect(outcomes[1]!.delivered).toBe(true)
    // Nothing is sent to an address that does not exist.
    expect(announceMock).toHaveBeenCalledTimes(1)
  })

  it("reports a refused announce as a plain failure", async () => {
    const { deps } = makeDeps(vi.fn(async () => ({ status: "failed", reason: "x" })))
    const outcomes = await sendPotInvites("d1", [members[0]!], 2, deps)
    expect(outcomes[0]).toMatchObject({ delivered: false, reason: "failed" })
  })

  it("re-announces on a resend rather than minting a second row", async () => {
    const { deps, announceMock, addIfAbsent } = makeDeps()
    await sendPotInvites("d1", [members[0]!], 2, deps)
    addIfAbsent.mockResolvedValueOnce({ inserted: false })
    await sendPotInvites("d1", [members[0]!], 2, deps)

    // Same request id both times: the recipient sees one invite, announced twice.
    expect(announceMock).toHaveBeenCalledTimes(2)
    expect(announceMock.mock.calls.every((c) => c[0].requestId === "pot-invite-d1-alice")).toBe(
      true,
    )
    expect(
      addIfAbsent.mock.calls.every((c) => (c[0] as { id: string }).id === "pot-invite-d1-alice"),
    ).toBe(true)
  })
})

describe("sharePotWithMembers", () => {
  it("announces the pot URL as the request link to each member", async () => {
    const { deps, announceMock } = makeDeps()
    const xmtp: PotXmtpDeps = deps
    const outcomes = await sharePotWithMembers("d1", members, "https://w/link#frag", 3, xmtp)
    expect(outcomes.every((o) => o.delivered)).toBe(true)
    expect(announceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        link: "https://w/link#frag",
        amountAtomic: "0",
        // Named after the draft, so a member's pending row is replaced rather than doubled.
        requestId: "pot-link-d1",
      }),
    )
  })

  it("never throws on a broadcaster failure", async () => {
    const { deps } = makeDeps(vi.fn(async () => ({ status: "failed", reason: "x" })))
    const outcomes = await sharePotWithMembers("d1", members, "u", 3, deps)
    expect(outcomes.every((o) => !o.delivered)).toBe(true)
  })
})

describe("pot invites", () => {
  it("leaves a pot's wire shape as it was", async () => {
    const { deps, announceMock } = makeDeps()
    await sendPotInvites("d1", [members[0]!], 2, deps)
    expect(announceMock).toHaveBeenCalledWith(
      expect.objectContaining({ potKind: "pot", note: "Pot invite (2 members)" }),
    )
  })
})

describe("newPotInviteRow", () => {
  it("mints a pending outgoing row keyed by the invite request id", () => {
    const row = newPotInviteRow("d9", members[1]!, "net", 6)
    expect(row.id).toBe("pot-invite-d9-bob")
    expect(row.direction).toBe("outgoing")
    expect(row.tokenDecimals).toBe(6)
    expect(row.networkId).toBe("net")
  })
})
