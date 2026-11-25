// @vitest-environment node
import { describe, expect, it } from "vitest"
import { memoryStore } from "@obsidion/front-core/headless"
import { cutoverAccount } from "../../../src/flows/cutover/cutoverAccount"

type Session = Parameters<typeof cutoverAccount>[0]

function sessionOf(handle: string | null, registrations: { failed: boolean }) {
  return {
    identity: memoryStore({
      value: handle === null ? null : { handle, address: "0xabc" },
      loaded: true,
      failed: false,
    }).readonly,
    registrations: {
      view: memoryStore({ records: [], loaded: !registrations.failed, ...registrations }).readonly,
    },
    page: { now: () => 0 },
  } as unknown as Session
}

describe("cutoverAccount", () => {
  it("has no pill for an account without a tag", () => {
    expect(cutoverAccount(sessionOf(null, { failed: false }))).toBeUndefined()
  })

  it("names the tag, and holds its logout while the registrations can't be read", () => {
    const readable = cutoverAccount(sessionOf("brave-otter-42", { failed: false }))
    const unreadable = cutoverAccount(sessionOf("brave-otter-42", { failed: true }))
    expect([readable?.tag, readable?.logout?.blocked(), unreadable?.logout?.blocked()]).toEqual([
      "brave-otter-42",
      false,
      true,
    ])
  })
})
