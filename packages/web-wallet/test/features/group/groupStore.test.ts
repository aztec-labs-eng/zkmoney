// @vitest-environment node
/** The local group index: a group has no contract, so this record IS the group. Reads are
 *  fail-closed — a half-decodable roster would silently drop a member and move everyone's
 *  balance — and a merge never forgets a signing key it has already been told. */
import { describe, expect, it } from "vitest"
import type { DraftStorage } from "../../../src/features/paylink/linkRecords"
import {
  forgetGroup,
  hasLeftGroup,
  openGroup,
  GROUP_RECORDS_KEY,
  listGroups,
  loadGroup,
  noteGroupMember,
  normalizeTag,
  rememberGroup,
  rosterTags,
} from "../../../src/features/group/groupStore"

const PUBKEY = `0x${"11".repeat(64)}`
const OTHER_PUBKEY = `0x${"22".repeat(64)}`
const ADDRESS = `0x${"ab".repeat(32)}`

function fakeStorage(seed: Record<string, string> = {}): DraftStorage {
  const map = new Map(Object.entries(seed))
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

const group = (over: Record<string, unknown> = {}) => ({
  groupId: "1700000000-ab12cd",
  name: "Ski trip",
  members: [{ tag: "alice" }, { tag: "bob" }],
  role: "created" as const,
  ...over,
})

describe("group store", () => {
  it("round-trips a group and lists it newest first", () => {
    const storage = fakeStorage()
    rememberGroup(storage, group(), 100)
    rememberGroup(storage, group({ groupId: "1700000001-ff99aa", name: "Flat" }), 200)
    expect(listGroups(storage).map((g) => g.name)).toEqual(["Flat", "Ski trip"])
    expect(rosterTags(loadGroup(storage, "1700000000-ab12cd")!)).toEqual(["alice", "bob"])
  })

  it("normalizes tags so one member is not three", () => {
    const storage = fakeStorage()
    const saved = rememberGroup(storage, group({ members: [{ tag: " @Alice " }, { tag: "bob" }] }))
    expect(saved.members[0]!.tag).toBe("alice")
    expect(normalizeTag("@@BOB  ")).toBe("bob")
  })

  it("drops a duplicate member rather than double-counting them", () => {
    const storage = fakeStorage()
    const saved = rememberGroup(
      storage,
      group({ members: [{ tag: "alice" }, { tag: "@Alice" }, { tag: "bob" }] }),
    )
    expect(rosterTags(saved)).toEqual(["alice", "bob"])
  })

  it("keeps createdAt and the created role through a merge", () => {
    const storage = fakeStorage()
    rememberGroup(storage, group(), 100)
    const merged = rememberGroup(storage, group({ role: "joined" }), 500)
    expect(merged.role).toBe("created")
    expect(merged.createdAt).toBe(100)
  })

  it("never forgets a signing key a later announcement has not learned", () => {
    const storage = fakeStorage()
    rememberGroup(storage, group({ members: [{ tag: "alice", signerPubkey: PUBKEY }] }))
    const merged = rememberGroup(storage, group({ members: [{ tag: "alice" }, { tag: "bob" }] }))
    expect(merged.members[0]!.signerPubkey).toBe(PUBKEY)
    expect(merged.members[1]!.signerPubkey).toBeUndefined()
  })

  it("takes what a join delivered without touching the rest of the roster", () => {
    const storage = fakeStorage()
    rememberGroup(storage, group())
    const join = { tag: "bob", signerPubkey: OTHER_PUBKEY, address: ADDRESS }
    const updated = noteGroupMember(storage, "1700000000-ab12cd", join, 5)!
    expect(updated.members[1]).toEqual({ ...join, joinedAt: 5 })
    expect(updated.members[0]).toEqual({ tag: "alice" })
  })

  it("keeps the first time a join landed", () => {
    const storage = fakeStorage()
    rememberGroup(storage, group())
    const join = { tag: "bob", signerPubkey: OTHER_PUBKEY }
    noteGroupMember(storage, "1700000000-ab12cd", join, 5)
    expect(noteGroupMember(storage, "1700000000-ab12cd", join, 9)!.members[1]!.joinedAt).toBe(5)
  })

  it("answers null for a join on a group this device does not hold", () => {
    expect(noteGroupMember(fakeStorage(), "1700000000-ab12cd", { tag: "bob" })).toBeNull()
  })

  describe("fail-closed reads", () => {
    const reads = (raw: string) => listGroups(fakeStorage({ [GROUP_RECORDS_KEY]: raw }))

    it("reads unparseable JSON as no groups at all", () => {
      expect(reads("{not json")).toEqual([])
      expect(reads('{"groupId":"x"}')).toEqual([])
    })

    it("drops a row missing its id, role or roster", () => {
      expect(
        reads(
          JSON.stringify([
            { ...group(), groupId: "" },
            { ...group(), role: "spectator" },
            { ...group(), members: [] },
            { ...group(), createdAt: "soon" },
          ]),
        ),
      ).toEqual([])
    })

    it("drops the whole group when one member will not decode", () => {
      // A partly-readable roster would exclude somebody from every balance without saying so.
      const rows = reads(
        JSON.stringify([{ ...group(), members: [{ tag: "alice" }, { tag: "!!" }], createdAt: 1 }]),
      )
      expect(rows).toEqual([])
    })

    it("drops a malformed key or address rather than storing it", () => {
      const [row] = reads(
        JSON.stringify([
          {
            ...group(),
            createdAt: 1,
            members: [{ tag: "alice", signerPubkey: "0xnope", address: "0x12" }],
          },
        ]),
      )
      expect(row!.members[0]).toEqual({ tag: "alice" })
    })

    it("keeps one bad row from taking the good ones with it", () => {
      const rows = reads(
        JSON.stringify([{ ...group(), createdAt: 2 }, { nonsense: true }, "also nonsense"]),
      )
      expect(rows.map((g) => g.groupId)).toEqual(["1700000000-ab12cd"])
    })

    it("refuses a roster past the wire's ceiling", () => {
      const many = Array.from({ length: 11 }, (_, i) => ({ tag: `m${i}` }))
      expect(reads(JSON.stringify([{ ...group(), createdAt: 1, members: many }]))).toEqual([])
    })
  })

  it("keeps a group open through a later roster announcement", () => {
    const storage = fakeStorage()
    rememberGroup(storage, group({ role: "created" }), 1)
    openGroup(storage, "1700000000-ab12cd", 5)
    rememberGroup(storage, group({ role: "joined" }))
    expect(listGroups(storage)[0]?.openedAt).toBe(5)
  })

  it("forgets a group without touching the others", () => {
    const storage = fakeStorage()
    rememberGroup(storage, group(), 1)
    rememberGroup(storage, group({ groupId: "1700000001-ff99aa" }), 2)
    forgetGroup(storage, "1700000000-ab12cd")
    expect(listGroups(storage).map((g) => g.groupId)).toEqual(["1700000001-ff99aa"])
  })

  it("keeps a group it left from coming back on a later roster announcement", () => {
    const storage = fakeStorage()
    rememberGroup(storage, group({ role: "joined" }), 1)
    forgetGroup(storage, "1700000000-ab12cd")
    rememberGroup(storage, group({ role: "joined" }))
    expect(hasLeftGroup(storage, "1700000000-ab12cd")).toBe(true)
    expect(loadGroup(storage, "1700000000-ab12cd")).toBeNull()
    rememberGroup(storage, group({ groupId: "1700000001-ff99aa" }))
    expect(listGroups(storage).map((g) => g.groupId)).toEqual(["1700000001-ff99aa"])
  })
})
