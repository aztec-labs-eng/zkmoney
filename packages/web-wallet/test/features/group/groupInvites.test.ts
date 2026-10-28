// @vitest-environment node
/** Bringing members into a group over the existing invite rail. The invitation carries the roster
 *  as it stands, so a member's device materialises the same group on receipt; the announcement
 *  re-states it once a join has delivered somebody's signing key, which is what makes their entries
 *  verifiable on every other device. */
import { describe, expect, it, vi } from "vitest"
import type { BroadcastStatus, StoredRequest } from "@obsidion/front-core"
import {
  announceGroupRoster,
  announceOwedRosters,
  sendGroupInvites,
  unverifiableMembers,
} from "../../../src/features/group/groupInvites"
import { manifestFromUrl } from "../../../src/features/group/groupManifest"
import type { GroupRecord } from "../../../src/features/group/groupStore"

const PUBKEY = `0x${"11".repeat(64)}`

const group = (over: Partial<GroupRecord> = {}): GroupRecord => ({
  groupId: "1700000000-ab12cd",
  name: "Ski trip",
  members: [
    { tag: "me", signerPubkey: PUBKEY },
    { tag: "alice", name: "Sally" },
    { tag: "bob", name: "Bob" },
  ],
  role: "created",
  createdAt: 1,
  ...over,
})

type AnnounceArgs = { requestId: string; link?: string; note?: string }
type Announce = (args: AnnounceArgs) => Promise<BroadcastStatus>

const sends: Announce = async () => ({ status: "sent", messageId: "m" })

function makeDeps(behaviour: Announce = sends) {
  const announce = vi.fn(behaviour)
  const addIfAbsent = vi.fn(async (_row: StoredRequest) => ({ inserted: true }))
  return {
    announce,
    addIfAbsent,
    deps: {
      broadcaster: { announce },
      sendOrQueue: vi.fn(async (_ref: string, tags: string[]) =>
        tags.map((tag) => ({ tag, delivered: false })),
      ),
      resolveXmtpAddress: vi.fn(async (tag: string) => `0x${tag}`),
      requesterTag: "me",
      networkId: "net",
      token: { address: "0xtoken", symbol: "zkUSD", decimals: 6 },
      store: { addIfAbsent },
      origin: "https://w",
    },
  }
}

describe("sendGroupInvites", () => {
  it("invites everyone but the creator, one row and one message each", async () => {
    const { deps, announce, addIfAbsent } = makeDeps()
    const outcomes = await sendGroupInvites(group(), deps)
    expect(outcomes.map((o) => o.tag)).toEqual(["alice", "bob"])
    expect(outcomes.every((o) => o.delivered)).toBe(true)
    expect(addIfAbsent).toHaveBeenCalledTimes(2)
    expect(addIfAbsent.mock.calls[0]![0]).toMatchObject({
      id: "pot-invite-1700000000-ab12cd-alice",
      direction: "outgoing",
      status: "pending",
      invite: "split-pot",
      potKind: "group",
      potName: "Ski trip",
    })
    expect(announce).toHaveBeenCalledTimes(2)
  })

  it("carries the roster on the invitation so the invitee's device holds the same group", async () => {
    const { deps, announce } = makeDeps()
    await sendGroupInvites(group(), deps)
    const sent = announce.mock.calls[0]![0]
    expect(sent.note).toBe("Group invite: Ski trip (3 members)")
    const manifest = manifestFromUrl(sent.link!)!
    expect(manifest.groupId).toBe("1700000000-ab12cd")
    expect(manifest.members.map((m) => m.tag)).toEqual(["me", "alice", "bob"])
    expect(manifest.members[0]!.signerPubkey).toBe(PUBKEY)
  })

  it("keeps the row even when the message cannot be delivered", async () => {
    const { deps, addIfAbsent } = makeDeps(async () => ({
      status: "skipped",
      reason: "no-xmtp-address",
    }))
    const outcomes = await sendGroupInvites(group(), deps)
    expect(addIfAbsent).toHaveBeenCalledTimes(2)
    expect(outcomes.every((o) => !o.delivered)).toBe(true)
  })

  it("still persists the rows with no messaging at all", async () => {
    const { deps, addIfAbsent } = makeDeps()
    const outcomes = await sendGroupInvites(group(), { ...deps, broadcaster: null })
    expect(addIfAbsent).toHaveBeenCalledTimes(2)
    expect(outcomes.every((o) => !o.delivered)).toBe(true)
  })
})

describe("resending a group invite", () => {
  it("narrows to the named member and re-announces the invite that already exists", async () => {
    const { deps, announce, addIfAbsent } = makeDeps()
    await sendGroupInvites(group(), deps)
    announce.mockClear()
    addIfAbsent.mockClear()
    addIfAbsent.mockResolvedValue({ inserted: false })

    const outcomes = await sendGroupInvites(group(), deps, ["alice"])
    expect(outcomes.map((o) => o.tag)).toEqual(["alice"])
    expect(announce).toHaveBeenCalledTimes(1)
    // Same request id as the first send: the recipient sees one invite, announced twice.
    expect(announce.mock.calls[0]![0].requestId).toBe("pot-invite-1700000000-ab12cd-alice")
    expect(addIfAbsent).toHaveBeenCalledTimes(1)
  })

  it("never resends to the creator, even when named", async () => {
    const { deps, announce } = makeDeps()
    expect(await sendGroupInvites(group(), deps, ["me"])).toEqual([])
    expect(announce).not.toHaveBeenCalled()
  })

  it("names the unresolvable member rather than reporting a generic failure", async () => {
    const { deps, announce } = makeDeps()
    const unresolvable = { ...deps, resolveXmtpAddress: async () => null }
    const [outcome] = await sendGroupInvites(group(), unresolvable, ["alice"])
    expect(outcome).toMatchObject({ tag: "alice", delivered: false, reason: "unreachable" })
    expect(announce).not.toHaveBeenCalled()
  })

  it("reports a refused announce as a plain failure", async () => {
    const { deps } = makeDeps(async () => ({ status: "failed", reason: "x" }))
    const [outcome] = await sendGroupInvites(group(), deps, ["alice"])
    expect(outcome).toMatchObject({ delivered: false, reason: "failed" })
  })
})

describe("announceGroupRoster", () => {
  it("re-states the roster under the group's own row id", async () => {
    const { deps, announce } = makeDeps()
    await announceGroupRoster(group(), deps)
    const sent = announce.mock.calls[0]![0]
    expect(sent.requestId).toBe("pot-link-1700000000-ab12cd")
    expect(manifestFromUrl(sent.link!)!.members).toHaveLength(3)
  })

  it("reports every member undelivered rather than throwing with no messaging", async () => {
    const { deps } = makeDeps()
    const outcomes = await announceGroupRoster(group(), { ...deps, broadcaster: null })
    expect(outcomes.map((o) => o.tag)).toEqual(["alice", "bob"])
    expect(outcomes.every((o) => !o.delivered)).toBe(true)
  })
})

describe("unverifiableMembers", () => {
  it("names everyone whose signing key has not reached this device", () => {
    expect(unverifiableMembers(group())).toEqual(["alice", "bob"])
    expect(unverifiableMembers(group({ members: [{ tag: "me", signerPubkey: PUBKEY }] }))).toEqual(
      [],
    )
  })
})

describe("announceOwedRosters", () => {
  it("sends nothing and remembers nothing before messaging is up", async () => {
    const reached = new Set<string>()
    const { deps, announce } = makeDeps()
    await announceOwedRosters([group()], { ...deps, broadcaster: null }, reached)
    expect(reached.size).toBe(0)

    await announceOwedRosters([group()], deps, reached)
    expect(announce).toHaveBeenCalledTimes(2)
  })

  it("retries only the member a send missed, and never re-sends a roster that landed", async () => {
    const reached = new Set<string>()
    let bobFails = true
    const { deps, announce } = makeDeps(async (args) =>
      bobFails && (args as { recipientXmtpAddress?: string }).recipientXmtpAddress === "0xbob"
        ? { status: "failed", reason: "down" }
        : { status: "sent", messageId: "m" },
    )
    await announceOwedRosters([group()], deps, reached)
    expect(announce).toHaveBeenCalledTimes(2)

    bobFails = false
    await announceOwedRosters([group()], deps, reached)
    expect(announce).toHaveBeenCalledTimes(3)
    expect(announce.mock.calls[2]![0]).toMatchObject({ recipientXmtpAddress: "0xbob" })

    await announceOwedRosters([group()], deps, reached)
    expect(announce).toHaveBeenCalledTimes(3)
  })
})
