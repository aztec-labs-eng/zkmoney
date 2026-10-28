/** A join tapped before this tab's messaging starts waits in the outbox; with messaging up it goes out directly. */
import { beforeEach, describe, expect, it, vi } from "vitest"

const PUBKEY = `0x${"ab".repeat(64)}`
const ME = `0x${"0b".repeat(32)}`

const h = vi.hoisted(() => ({
  broadcaster: null as null | { signalAccepted: ReturnType<typeof vi.fn> },
  sendOrQueue: vi.fn(async () => [{ tag: "alice", delivered: false }]),
  accept: vi.fn(async () => ({ applied: true })),
}))

vi.mock("../../../src/platform/xmtp/xmtpLifecycle", () => ({
  getRequestBroadcaster: () => h.broadcaster,
}))
vi.mock("../../../src/features/group/messageOutbox", () => ({ sendOrQueue: h.sendOrQueue }))
vi.mock("../../../src/features/contacts/registryResolution", () => ({
  verifyTag: async () => ({ xmtpAddress: "0xa11ce" }),
}))
vi.mock("../../../src/features/contacts/ownPotKey", () => ({ ownPotSigningPubkey: async () => PUBKEY }))
vi.mock("../../../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "bob", address: ME }),
}))
vi.mock("../../../src/lib/analytics", () => ({ fireEvent: vi.fn(), requestAmountBucket: () => "0" }))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  getActiveNetworkId: () => "net",
}))
vi.mock("../../../src/platform/session", () => ({
  session: () => ({
    requests: {
      get: async () => ({ id: "pot-invite-g1-bob", contactTag: "alice", potKind: "group" }),
      accept: h.accept,
    },
  }),
}))

const { acceptRequestById } = await import("../../../src/features/contacts/requestActions")

beforeEach(() => {
  h.broadcaster = null
  h.sendOrQueue.mockClear()
  h.accept.mockClear()
})

describe("joining an invite", () => {
  it("queues the join for the creator before messaging starts, and still records it", async () => {
    expect(await acceptRequestById("pot-invite-g1-bob")).toBe(true)
    expect(h.sendOrQueue).toHaveBeenCalledWith(
      "pot-invite-g1-bob",
      ["alice"],
      expect.objectContaining({ requestId: "pot-invite-g1-bob", signingPubkey: PUBKEY }),
    )
    expect(h.accept).toHaveBeenCalledWith("pot-invite-g1-bob")
  })

  it("sends the join directly once messaging is up", async () => {
    const signalAccepted = vi.fn(async () => ({ status: "sent" }))
    h.broadcaster = { signalAccepted }
    await acceptRequestById("pot-invite-g1-bob")
    expect(signalAccepted).toHaveBeenCalledWith(
      expect.objectContaining({ recipientXmtpAddress: "0xa11ce", requestId: "pot-invite-g1-bob" }),
    )
    expect(h.sendOrQueue).not.toHaveBeenCalled()
  })
})
