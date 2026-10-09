import { AccountServiceError } from "@obsidion/front-core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { attributeStashedInvite, stashInviteCode } from "../src/features/onboarding/inviteCode"

describe("invite code", () => {
  const attributeInvite = vi.fn(async (_code: string) => {})
  const client = vi.fn(() => ({ attributeInvite }))

  afterEach(() => {
    sessionStorage.clear()
    attributeInvite.mockClear()
    client.mockClear()
  })

  it("stashes a well-formed code and sends it once after the passkey", async () => {
    expect(stashInviteCode("bcd2345")).toBe(true)
    await attributeStashedInvite(client)
    expect(attributeInvite).toHaveBeenCalledWith("bcd2345")
    await attributeStashedInvite(client)
    expect(attributeInvite).toHaveBeenCalledTimes(1)
  })

  it("stores nothing for a malformed code and attributes nothing", async () => {
    expect(stashInviteCode("not-a-code")).toBe(false)
    await attributeStashedInvite(client)
    expect(client).not.toHaveBeenCalled()
  })

  it("drops a code the service does not know", async () => {
    stashInviteCode("bcd2345")
    attributeInvite.mockRejectedValueOnce(new AccountServiceError(404, "invite_code_unknown", {}))
    await attributeStashedInvite(client)
    await attributeStashedInvite(client)
    expect(attributeInvite).toHaveBeenCalledTimes(1)
  })

  it("keeps the code when the service cannot answer", async () => {
    stashInviteCode("bcd2345")
    attributeInvite.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    attributeInvite.mockRejectedValueOnce(new AccountServiceError(503, "down", {}))
    await attributeStashedInvite(client)
    await attributeStashedInvite(client)
    await attributeStashedInvite(client)
    expect(attributeInvite).toHaveBeenCalledTimes(3)
    await attributeStashedInvite(client)
    expect(attributeInvite).toHaveBeenCalledTimes(3)
  })
})
