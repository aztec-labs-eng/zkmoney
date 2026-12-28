/** The contacts Selectors: what the search panel knows of a tag, the failure its field shows, and whether a contact has upgraded. */
import { describe, expect, it } from "vitest"
import type {
  Lookup,
  NameProbe,
  QueryState,
  RegistryTagResolution,
} from "@obsidion/front-core/headless"
import {
  contactSaveError,
  inlinePanelState,
  inlineResolution,
  listedContacts,
  reservedAnswer,
  searchShows,
  selectRecipientUpgraded,
} from "../../src/contacts/contactsView"
import { errorCatalog } from "../../src/errorCatalog"

const resolved: RegistryTagResolution = {
  status: "resolved",
  account: "0x00000000000000000000000000000000000000aa",
  l2Address: "0xalice",
  rollupId: "r1",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  bootstrapOwner: "0x00000000000000000000000000000000000000b0",
}
const waiting: Lookup<RegistryTagResolution> = { status: "waiting", late: false }
const answered = (value: RegistryTagResolution): Lookup<RegistryTagResolution> => ({
  status: "answered",
  value,
})

describe("inlineResolution", () => {
  it.each([
    ["no tag", null, answered(resolved), undefined, null],
    [
      "an answer",
      "alice",
      answered(resolved),
      undefined,
      { tag: "alice", status: "found", address: "0xalice" },
    ],
    [
      "a stale rollup",
      "alice",
      answered({ status: "staleRollup" }),
      undefined,
      { tag: "alice", status: "not_upgraded" },
    ],
    [
      "no one",
      "alice",
      answered({ status: "notFound" }),
      undefined,
      { tag: "alice", status: "not_found" },
    ],
    [
      "a failed read",
      "alice",
      { status: "failed", error: new Error("down") },
      undefined,
      { tag: "alice", status: "failed" },
    ],
    [
      "a read again",
      "alice",
      waiting,
      { tag: "alice", value: resolved },
      { tag: "alice", status: "found", address: "0xalice" },
    ],
    [
      "another tag's answer",
      "bob",
      waiting,
      { tag: "alice", value: resolved },
      { tag: "bob", status: "resolving" },
    ],
  ] as const)("reads %s", (_, tag, read, last, expected) => {
    expect(inlineResolution(tag, read, last)).toEqual(expected)
  })
})

describe("reservedAnswer", () => {
  const probe = (status: NameProbe["status"]): Lookup<NameProbe> => ({
    status: "answered",
    value: { status, grantValid: false, grantBound: false },
  })
  it.each([
    [probe("reserved"), true],
    [probe("blocked-reserved"), true],
    [probe("available"), false],
    [{ status: "failed", error: new Error("down") }, "failed"],
    [{ status: "waiting", late: false }, null],
  ] as const)("answers %j as %s", (read, expected) => {
    expect(reservedAnswer(read)).toBe(expected)
  })
})

describe("inlinePanelState", () => {
  it.each([
    ["the Registry's read", { tag: "alice", status: "failed" }, false],
    ["the claim server's read", { tag: "alice", status: "not_found" }, "failed"],
  ] as const)("shows a failed %s as unavailable, not as nobody", (_, resolved, held) => {
    expect(inlinePanelState([], "alice", resolved, undefined, held)).toEqual({
      kind: "failed",
      tag: "alice",
      code: "contact.unavailable",
    })
  })
})

describe("contactSaveError", () => {
  const failed = { code: "contact.changed", query: "alice", generation: 1 } as const
  it.each([
    ["no failure", { generation: 1, saving: false }, "alice", false],
    ["its own query", { generation: 1, saving: false, failure: failed }, "alice", true],
    ["another query", { generation: 1, saving: false, failure: failed }, "alicex", false],
    ["a dismiss since", { generation: 2, saving: false, failure: failed }, "alice", false],
  ] as const)("shows a failure for %s: %s", (_, s, query, shown) => {
    expect(contactSaveError(s, query) !== "").toBe(shown)
  })

  it.each(["contact.changed", "contact.unverified", "contact.unsaved"] as const)(
    "words a %s failure as its code's catalog entry",
    (code) => {
      const s = { generation: 1, saving: false, failure: { code, query: "alice", generation: 1 } }
      expect(contactSaveError(s, "alice")).toBe(errorCatalog[code].words)
    },
  )
})

describe("selectRecipientUpgraded", () => {
  const ready = (
    value: RegistryTagResolution,
    held: object = {},
  ): QueryState<RegistryTagResolution> => ({
    status: "ready",
    refreshing: false,
    value,
    ...held,
  })
  it.each([
    ["a read on its way", { status: "pending", refreshing: true }, undefined],
    ["an answer read again", ready({ status: "staleRollup" }, { refreshing: true }), undefined],
    ["a retired rollup", ready({ status: "staleRollup" }), false],
    ["an upgraded tag", ready(resolved), true],
    ["no one", ready({ status: "notFound" }), true],
    ["a failed read", { status: "failed", refreshing: false, error: new Error("down") }, true],
    ["a failed read again", ready({ status: "staleRollup" }, { error: new Error("down") }), true],
  ] as const)("answers %s with %s", (_, read, expected) => {
    expect(selectRecipientUpgraded(read as QueryState<RegistryTagResolution>)).toBe(expected)
  })
})

describe("searchShows", () => {
  const ada = { tag: "ada", id: "ada" } as Parameters<typeof searchShows>[0][number]

  it("lists matching contacts at once while the registry reads, with no Looking up", () => {
    expect(searchShows([ada], "ad", 1, { kind: "looking-up", tag: "ad" })).toBe("results")
  })

  it("shows only Looking up while the registry reads with no contact to match", () => {
    expect(searchShows([ada], "zed", 0, { kind: "looking-up", tag: "zed" })).toBe("looking-up")
  })

  it("lists matching contacts in place of No one found", () => {
    expect(searchShows([ada], "ad", 1, { kind: "no-user-found", tag: "ad" })).toBe("results")
  })

  it("says No one found once nothing matches and the registry has no one", () => {
    expect(searchShows([ada], "zed", 0, { kind: "no-user-found", tag: "zed" })).toBe("no-one")
    expect(searchShows([], "Sam Smith", 0, { kind: "none" })).toBe("no-one")
  })

  it("lists a tag the registry found with no contact to match", () => {
    expect(searchShows([], "bo", 0, { kind: "add-offer", tag: "bo" })).toBe("results")
  })

  it("names the user's own tag and shows nothing for an empty field", () => {
    expect(searchShows([], "@joe", 0, { kind: "none" }, "joe")).toBe("own")
    expect(searchShows([], " ", 0, { kind: "none" })).toBe("idle")
  })
})

describe("listedContacts", () => {
  it("leaves out a sender the wallet added", () => {
    const added = { address: "0xada" }
    const paid = { address: "0xkit", autoAdded: false }
    expect(listedContacts([added, { address: "0xsam", autoAdded: true }, paid])).toEqual([
      added,
      paid,
    ])
  })
})
