import { beforeEach, describe, expect, it, vi } from "vitest"
import { AccountServiceError } from "@obsidion/front-core"
import {
  INBOUND_INVITE_TTL_MS,
  attributeInboundInvite,
  captureInboundInvite,
  inboundInvite,
} from "../src/features/invite/inboundInvite"

const WALLET = "https://wallet.zk.money"

beforeEach(() => localStorage.clear())

describe("captureInboundInvite", () => {
  it("keeps an invite link's code for a week", () => {
    captureInboundInvite(`${WALLET}/?invite=k7mv2xq`, 0)
    expect(inboundInvite(INBOUND_INVITE_TTL_MS - 1)).toBe("k7mv2xq")
    expect(inboundInvite(INBOUND_INVITE_TTL_MS)).toBeUndefined()
  })

  it("keeps nothing for a tag invite, a malformed code or a visit without one", () => {
    captureInboundInvite(`${WALLET}/?invite=@alice`, 0)
    captureInboundInvite(`${WALLET}/?invite=k7mv2xa`, 0)
    captureInboundInvite(`${WALLET}/claim`, 0)
    expect(inboundInvite(1)).toBeUndefined()
  })
})

describe("attributeInboundInvite", () => {
  beforeEach(() => captureInboundInvite(`${WALLET}/?invite=k7mv2xq`, 0))

  it("names the code once, then forgets it", async () => {
    const client = { attributeInvite: vi.fn(async () => {}) }
    await attributeInboundInvite(client, 1)
    await attributeInboundInvite(client, 2)
    expect(client.attributeInvite.mock.calls).toEqual([["k7mv2xq"]])
  })

  it.each([400, 403, 404, 409])("forgets the code after a %i refusal", async (status) => {
    const client = {
      attributeInvite: vi.fn(async () => {
        throw new AccountServiceError(status, "refused")
      }),
    }
    await attributeInboundInvite(client, 1)
    expect(inboundInvite(2)).toBeUndefined()
  })

  it("keeps the code for the next claim after a failure that may pass", async () => {
    const client = {
      attributeInvite: vi.fn(async () => {
        throw new AccountServiceError(503, "unavailable")
      }),
    }
    await attributeInboundInvite(client, 1)
    expect(inboundInvite(2)).toBe("k7mv2xq")
  })

  it("does nothing without a code", async () => {
    localStorage.clear()
    const client = { attributeInvite: vi.fn(async () => {}) }
    await attributeInboundInvite(client, 1)
    expect(client.attributeInvite).not.toHaveBeenCalled()
  })
})
