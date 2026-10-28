// @vitest-environment node
/** The roster carrier. Nothing on chain names a group's members, so this string is the whole of
 *  what a member's device learns about who is in it — and it has to fit the invite rail's link cap
 *  at a full roster. Fail-closed: a manifest with one bad member is no manifest. */
import { describe, expect, it } from "vitest"
import {
  clampGroupName,
  encodeGroupManifest,
  groupManifestUrl,
  manifestFromUrl,
  manifestUrlFits,
  parseGroupManifest,
} from "../../../src/features/group/groupManifest"
import {
  applyGroupJoins,
  createGroupRosterResolver,
  syncGroupsFromRequests,
} from "../../../src/features/group/groupSync"
import { listGroups, rememberGroup } from "../../../src/features/group/groupStore"
import type { DraftStorage } from "../../../src/features/paylink/linkRecords"

const GROUP_ID = "1700000000-ab12cd"
const PUBKEY = `0x${"11".repeat(64)}`
const ADDRESS = `0x${"ab".repeat(32)}`

function fakeStorage(): DraftStorage {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

describe("group manifest", () => {
  it("round-trips a roster, keys and addresses included", () => {
    const manifest = {
      groupId: GROUP_ID,
      name: "Ski trip",
      members: [{ tag: "alice", signerPubkey: PUBKEY, address: ADDRESS }, { tag: "bob" }],
    }
    expect(parseGroupManifest(encodeGroupManifest(manifest))).toEqual(manifest)
  })

  it("survives a name with the delimiters in it", () => {
    const encoded = encodeGroupManifest({
      groupId: GROUP_ID,
      name: "A.b~c d",
      members: [{ tag: "alice" }],
    })
    expect(parseGroupManifest(encoded)!.name).toBe("A.b~c d")
  })

  it("normalizes tags so two devices derive the same roster", () => {
    const encoded = encodeGroupManifest({
      groupId: GROUP_ID,
      members: [{ tag: "@Alice" }, { tag: "BOB" }],
    })
    expect(parseGroupManifest(encoded)!.members.map((m) => m.tag)).toEqual(["alice", "bob"])
  })

  describe("fail-closed", () => {
    const cases: [string, string][] = [
      ["nonsense", "nonsense"],
      ["a version this build cannot read", `g9.${GROUP_ID}..alice::`],
      ["a groupId that is not one", "g1.not-an-id..alice::"],
      ["an empty roster", `g1.${GROUP_ID}..`],
      ["a member with no tag", `g1.${GROUP_ID}..::`],
      ["a duplicated member", `g1.${GROUP_ID}..alice::~alice::`],
      ["a malformed signing key", `g1.${GROUP_ID}..alice:nope:`],
      ["a malformed address", `g1.${GROUP_ID}..alice::0x12`],
      ["a member missing its fields", `g1.${GROUP_ID}..alice`],
    ]
    it.each(cases)("refuses %s", (_why, value) => {
      expect(parseGroupManifest(value)).toBeNull()
    })

    it("refuses a roster past the wire's ceiling", () => {
      const roster = Array.from({ length: 11 }, (_, i) => `m${i}::`).join("~")
      expect(parseGroupManifest(`g1.${GROUP_ID}..${roster}`)).toBeNull()
    })
  })

  it("fits the invite rail's link cap at a full ten-member roster", () => {
    const members = Array.from({ length: 10 }, (_, i) => ({
      tag: `member-with-a-long-tag-${i}`.padEnd(64, "x").slice(0, 64),
      signerPubkey: PUBKEY,
      address: ADDRESS,
    }))
    const url = groupManifestUrl("https://wallet.zk.money", {
      groupId: GROUP_ID,
      name: "A very long group name here",
      members,
    })
    expect(manifestUrlFits(url)).toBe(true)
    expect(manifestFromUrl(url)!.members).toHaveLength(10)
  })

  it("keeps the group's name and roster in the fragment, which never reaches a server", () => {
    const url = new URL(
      groupManifestUrl("https://w", {
        groupId: GROUP_ID,
        name: "Lisbon trip",
        members: [{ tag: "alice" }],
      }),
    )
    expect(url.pathname).toBe("/groups")
    expect(url.search).toBe("")
    expect(url.hash.startsWith("#g1.")).toBe(true)
  })

  it("reads no manifest out of a link that carries none", () => {
    expect(manifestFromUrl("https://w/link#somepaylinkfragment")).toBeNull()
    expect(manifestFromUrl("https://w/groups")).toBeNull()
  })

  it("caps a typed name at the wire's byte budget without splitting a character", () => {
    expect(clampGroupName("Ski trip")).toBe("Ski trip")
    expect(clampGroupName("🎿".repeat(20))).toBe("🎿".repeat(12))
  })
})

describe("syncGroupsFromRequests", () => {
  it("materialises a group from the roster on an invite row", () => {
    const storage = fakeStorage()
    const url = groupManifestUrl("https://w", {
      groupId: GROUP_ID,
      name: "Ski trip",
      members: [{ tag: "alice" }, { tag: "bob" }],
    })
    syncGroupsFromRequests(storage, [{ createdAt: 1, contactTag: "alice", link: url } as never])
    expect(listGroups(storage)[0]).toMatchObject({ groupId: GROUP_ID, name: "Ski trip" })
  })

  it("lets a later announcement fill in a signing key without losing the earlier roster", () => {
    const storage = fakeStorage()
    const first = groupManifestUrl("https://w", {
      groupId: GROUP_ID,
      members: [{ tag: "alice", signerPubkey: PUBKEY }, { tag: "bob" }],
    })
    const second = groupManifestUrl("https://w", {
      groupId: GROUP_ID,
      members: [{ tag: "alice" }, { tag: "bob", signerPubkey: PUBKEY }],
    })
    syncGroupsFromRequests(storage, [
      { createdAt: 2, contactTag: "alice", link: second } as never,
      { createdAt: 1, contactTag: "alice", link: first } as never,
    ])
    expect(listGroups(storage)[0]!.members.every((m) => m.signerPubkey === PUBKEY)).toBe(true)
  })

  it("takes a roster only from the creator, so a member cannot rewrite it", () => {
    const storage = fakeStorage()
    const real = groupManifestUrl("https://w", {
      groupId: GROUP_ID,
      members: [{ tag: "alice" }, { tag: "bob" }],
    })
    const forged = groupManifestUrl("https://w", {
      groupId: GROUP_ID,
      members: [
        { tag: "alice", signerPubkey: PUBKEY, address: ADDRESS },
        { tag: "bob" },
        { tag: "mallory" },
      ],
    })
    syncGroupsFromRequests(storage, [
      { createdAt: 1, contactTag: "alice", link: real } as never,
      { createdAt: 2, contactTag: "bob", link: forged } as never,
    ])
    expect(listGroups(storage)[0]!.members).toEqual([{ tag: "alice" }, { tag: "bob" }])
  })

  it("skips a row whose link is not a manifest", () => {
    const storage = fakeStorage()
    syncGroupsFromRequests(storage, [
      { createdAt: 1, link: "https://w/link#potfragment" } as never,
      { createdAt: 2 } as never,
    ])
    expect(listGroups(storage)).toEqual([])
  })
})

describe("applyGroupJoins", () => {
  const PUBKEY_2 = `0x${"22".repeat(64)}`

  const seed = (storage: DraftStorage) =>
    rememberGroup(storage, {
      groupId: GROUP_ID,
      name: "Ski trip",
      members: [{ tag: "me" }, { tag: "alice" }],
      role: "created",
    })

  const join = (over: Record<string, unknown> = {}) => ({
    id: `pot-invite-${GROUP_ID}-alice`,
    contactTag: "alice",
    direction: "outgoing",
    status: "accepted",
    invite: "split-pot",
    createdAt: 1,
    signingPubkey: PUBKEY_2,
    ...over,
  })

  it("seats the key and the address the joiner stated for themselves", () => {
    const storage = fakeStorage()
    seed(storage)
    const [updated] = applyGroupJoins(storage, [join({ joinerL2Address: ADDRESS }) as never])
    expect(updated!.members[1]).toEqual({
      tag: "alice",
      signerPubkey: PUBKEY_2,
      address: ADDRESS,
      joinedAt: expect.any(Number),
    })
  })

  it("ignores a join that carries no signing key, since the roster commits to one", () => {
    const storage = fakeStorage()
    seed(storage)
    expect(applyGroupJoins(storage, [join({ signingPubkey: undefined }) as never])).toEqual([])
  })

  it("ignores a join on a group this browser did not create", () => {
    const storage = fakeStorage()
    rememberGroup(storage, {
      groupId: GROUP_ID,
      members: [{ tag: "me" }, { tag: "alice" }],
      role: "joined",
    })
    expect(applyGroupJoins(storage, [join() as never])).toEqual([])
  })

  it("ignores an incoming row, which is somebody else's invite", () => {
    const storage = fakeStorage()
    seed(storage)
    expect(applyGroupJoins(storage, [join({ direction: "incoming" }) as never])).toEqual([])
  })
})

describe("createGroupRosterResolver", () => {
  it("hands the ingest an empty slot for a member whose key has not arrived", async () => {
    const storage = fakeStorage()
    rememberGroup(storage, {
      groupId: GROUP_ID,
      members: [{ tag: "me", signerPubkey: PUBKEY, address: ADDRESS }, { tag: "alice" }],
      role: "created",
    })
    const roster = await createGroupRosterResolver(storage).resolveGroupRoster(GROUP_ID)
    expect(roster).toEqual({
      memberTags: ["me", "alice"],
      signerPubkeys: [PUBKEY, ""],
      memberAddresses: [ADDRESS, undefined],
    })
  })

  it("answers null for a group this device knows nothing about", async () => {
    const resolver = createGroupRosterResolver(fakeStorage())
    expect(await resolver.resolveGroupRoster(GROUP_ID)).toBeNull()
  })
})
