// @vitest-environment node
/** An invite link's code waits in device storage for the signup it brought. */
import { beforeEach, describe, expect, it } from "vitest"
import {
  INBOUND_INVITE_TTL_MS,
  captureInboundInvite,
  inboundInvite,
  liveInvite,
} from "../../../src/flows/invite/inboundInvite"

let local: Map<string, string>
let refused: boolean
const stash = {
  get: (key: string) => local.get(key) ?? null,
  set: (key: string, value: string) => {
    if (refused) throw new Error("QuotaExceededError")
    local.set(key, value)
  },
  remove: (key: string) => void local.delete(key),
}
beforeEach(() => {
  local = new Map()
  refused = false
})

describe("captureInboundInvite", () => {
  it("keeps a well-formed code from the link", () => {
    captureInboundInvite(stash, "https://zk.money/?invite=abcd1234", 0)
    expect(inboundInvite(stash, 1)).toBe("abcd1234")
  })

  it("credits nothing, and does not throw, when the storage refuses the code", () => {
    refused = true
    captureInboundInvite(stash, "https://zk.money/?invite=abcd1234", 0)
    expect(inboundInvite(stash, 1)).toBeUndefined()
  })
})

describe("liveInvite", () => {
  it("shows the kept code until its hour ends, and none after", () => {
    const invite = { code: "abcd1234", at: 1_000 }
    expect(liveInvite(invite, 1_000 + INBOUND_INVITE_TTL_MS - 1)).toBe("abcd1234")
    expect(liveInvite(invite, 1_000 + INBOUND_INVITE_TTL_MS)).toBeUndefined()
  })
})
