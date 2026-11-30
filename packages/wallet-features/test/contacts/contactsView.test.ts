/** The contact search's Selectors: what the panel knows of a tag, and the failure the field shows. */
import { describe, expect, it } from "vitest"
import type { Lookup, NameProbe, RegistryTagResolution } from "@obsidion/front-core/headless"
import { contactSaveError, inlineResolution, reservedAnswer } from "../../src/contacts/contactsView"

const resolved: RegistryTagResolution = {
  status: "resolved",
  account: "0x00000000000000000000000000000000000000aa",
  l2Address: "0xalice",
  rollupId: "r1",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: "0x00000000000000000000000000000000000000b0",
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
      { tag: "alice", status: "not_found" },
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
    [{ status: "failed", error: new Error("down") }, false],
    [{ status: "waiting", late: false }, null],
  ] as const)("answers %j as %s", (read, expected) => {
    expect(reservedAnswer(read)).toBe(expected)
  })
})

describe("contactSaveError", () => {
  const failed = { code: "changed", query: "alice", generation: 1 } as const
  it.each([
    ["no failure", { generation: 1, saving: false }, "alice", false],
    ["its own query", { generation: 1, saving: false, failure: failed }, "alice", true],
    ["another query", { generation: 1, saving: false, failure: failed }, "alicex", false],
    ["a dismiss since", { generation: 2, saving: false, failure: failed }, "alice", false],
  ] as const)("shows a failure for %s: %s", (_, s, query, shown) => {
    expect(contactSaveError(s, query) !== "").toBe(shown)
  })
})
