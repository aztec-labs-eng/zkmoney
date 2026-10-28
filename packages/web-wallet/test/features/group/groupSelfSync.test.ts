// @vitest-environment node
/** A group this wallet created on one device reaches its other devices through the copies XMTP
 *  delivers of the creator's own invites and roster announcements. */
import { describe, expect, it, vi } from "vitest"
import type {
  BroadcastStatus,
  IncomingRequestInput,
  StoredRequest,
  RequestBroadcaster,
} from "@obsidion/front-core"
import {
  announceGroupRoster,
  groupInviteRow,
  sendGroupInvites,
} from "../../../src/features/group/groupInvites"
import {
  forgetGroup,
  listGroups,
  loadGroup,
  rememberGroup,
  type GroupRecord,
} from "../../../src/features/group/groupStore"
import { rememberOwnGroupMessage } from "../../../src/features/group/groupSync"
import type { DraftStorage } from "../../../src/features/paylink/linkRecords"

const ME_PK = `0x${"11".repeat(64)}`
const BOB_PK = `0x${"22".repeat(64)}`
const BOB_L2 = `0x${"b2".repeat(32)}`
const CAROL_PK = `0x${"33".repeat(64)}`
const GROUP_ID = "1700000000-ab12cd"

function local(): DraftStorage {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

const group = (over: Partial<GroupRecord> = {}): GroupRecord => ({
  groupId: GROUP_ID,
  name: "Ski trip",
  members: [{ tag: "me", signerPubkey: ME_PK }, { tag: "bob" }],
  role: "created",
  createdAt: 1,
  ...over,
})

type Announced = Parameters<RequestBroadcaster["announce"]>[0]

/** What the sending device wrote and put on the wire, as the other device receives it. */
async function sent(send: typeof sendGroupInvites | typeof announceGroupRoster, g: GroupRecord) {
  const announce = vi.fn(
    async (_: Announced): Promise<BroadcastStatus> => ({
      status: "sent",
      messageId: "m",
    }),
  )
  const rows: StoredRequest[] = []
  await send(g, {
    broadcaster: { announce },
    resolveXmtpAddress: async (tag) => `0x${tag}`,
    sendOrQueue: vi.fn(),
    requesterTag: "me",
    networkId: "net",
    token: { address: "0xtoken", symbol: "zkUSD", decimals: 6 },
    store: { addIfAbsent: async (row) => (rows.push(row), { inserted: true }) },
    origin: "https://w",
  })
  const inputs: IncomingRequestInput[] = announce.mock.calls.map(([a]) => ({
    requestId: a.requestId,
    requesterTag: a.requesterTag,
    amountAtomic: String(a.amountAtomic),
    decimals: a.token.decimals,
    tokenAddress: a.token.address,
    tokenSymbol: a.token.symbol,
    networkId: a.networkId,
    note: a.note,
    link: a.link,
    invite: a.invite,
    potKind: a.potKind,
    potName: a.potName,
  }))
  return { inputs, rows }
}

function rowStore() {
  const rows = new Map<string, StoredRequest>()
  return {
    rows,
    addIfAbsent: async (row: StoredRequest) => {
      if (rows.has(row.id)) return { inserted: false }
      rows.set(row.id, row)
      return { inserted: true }
    },
  }
}

const withoutTime = ({ createdAt: _c, ...row }: StoredRequest) => row

describe("rememberOwnGroupMessage", () => {
  it("rebuilds the group as created, with the exact invite row the sending device wrote", async () => {
    const storage = local()
    const store = rowStore()
    const { inputs, rows } = await sent(sendGroupInvites, group())
    expect(await rememberOwnGroupMessage(storage, store, inputs[0]!)).toEqual({ inserted: true })

    expect(loadGroup(storage, GROUP_ID)).toMatchObject({
      name: "Ski trip",
      role: "created",
      members: [{ tag: "me", signerPubkey: ME_PK }, { tag: "bob" }],
    })
    expect([...store.rows.values()].map(withoutTime)).toEqual(rows.map(withoutTime))
    expect(store.rows.get(`pot-invite-${GROUP_ID}-bob`)).toMatchObject({
      direction: "outgoing",
      status: "pending",
      contactTag: "bob",
    })
  })

  it("is a duplicate on the device that sent it", async () => {
    const storage = local()
    const store = rowStore()
    const { inputs, rows } = await sent(sendGroupInvites, group())
    rememberGroup(storage, group())
    for (const row of rows) await store.addIfAbsent(row)
    expect(await rememberOwnGroupMessage(storage, store, inputs[0]!)).toEqual({ inserted: false })
  })

  it("adds nothing back for a group this device left", async () => {
    const storage = local()
    const store = rowStore()
    const { inputs } = await sent(sendGroupInvites, group())
    rememberGroup(storage, group())
    forgetGroup(storage, GROUP_ID)
    expect(await rememberOwnGroupMessage(storage, store, inputs[0]!)).toBeNull()
    expect(listGroups(storage)).toEqual([])
    expect(store.rows.size).toBe(0)
  })

  it("takes keys, addresses and link joiners from a roster announcement and never drops them", async () => {
    const storage = local()
    const store = rowStore()
    const invite = (await sent(sendGroupInvites, group())).inputs[0]!
    await rememberOwnGroupMessage(storage, store, invite)

    const later = group({
      members: [
        { tag: "me", signerPubkey: ME_PK },
        { tag: "bob", signerPubkey: BOB_PK, address: BOB_L2 },
        { tag: "carol", signerPubkey: CAROL_PK },
      ],
    })
    const announcement = (await sent(announceGroupRoster, later)).inputs[0]!
    expect(announcement.invite).toBeUndefined()
    expect(await rememberOwnGroupMessage(storage, store, announcement)).toEqual({ inserted: true })
    const expected = [
      { tag: "me", signerPubkey: ME_PK },
      { tag: "bob", address: BOB_L2, signerPubkey: BOB_PK },
      { tag: "carol", signerPubkey: CAROL_PK },
    ]
    expect(loadGroup(storage, GROUP_ID)?.members).toEqual(expected)
    // The older invite, replayed from history after the announcement, changes nothing.
    expect(await rememberOwnGroupMessage(storage, store, invite)).toEqual({ inserted: false })
    expect(loadGroup(storage, GROUP_ID)?.members).toEqual(expected)
  })

  it("upgrades a group this device held as joined", async () => {
    const storage = local()
    rememberGroup(storage, { ...group(), role: "joined" })
    const { inputs } = await sent(sendGroupInvites, group())
    expect(await rememberOwnGroupMessage(storage, rowStore(), inputs[0]!)).toEqual({
      inserted: true,
    })
    expect(loadGroup(storage, GROUP_ID)?.role).toBe("created")
  })

  it("adds nothing when this wallet is not the roster's creator, or the link is not a roster", async () => {
    const storage = local()
    const store = rowStore()
    const { inputs } = await sent(
      sendGroupInvites,
      group({ members: [{ tag: "bob" }, { tag: "me" }] }),
    )
    // Sent by "me", but the roster it carries names bob as the creator.
    expect(await rememberOwnGroupMessage(storage, store, inputs[0]!)).toBeNull()
    expect(
      await rememberOwnGroupMessage(storage, store, {
        ...inputs[0]!,
        link: "https://w/pots/pot#x",
      }),
    ).toBeNull()
    expect(listGroups(storage)).toEqual([])
    expect(store.rows.size).toBe(0)
  })

  it("writes no row for a member the roster does not name", async () => {
    const storage = local()
    const store = rowStore()
    const { inputs } = await sent(sendGroupInvites, group())
    const stray = { ...inputs[0]!, requestId: `pot-invite-${GROUP_ID}-mallory` }
    expect(await rememberOwnGroupMessage(storage, store, stray)).toEqual({ inserted: true })
    expect(store.rows.size).toBe(0)
    expect(groupInviteRow(GROUP_ID, { tag: "bob" }, "net", 6).id).toBe(inputs[0]!.requestId)
  })
})
