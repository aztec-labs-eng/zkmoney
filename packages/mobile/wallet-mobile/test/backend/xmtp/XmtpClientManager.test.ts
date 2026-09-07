import { describe, expect, it, vi } from "vitest"

vi.mock("@react-native-async-storage/async-storage", () => ({ default: {} }))
vi.mock("@xmtp/react-native-sdk", () => ({ Client: {}, PublicIdentity: vi.fn() }))
vi.mock("@obsidion/sdk", () => ({
  ConnectBackContentTypeId: {},
  buildConnectBack: vi.fn(),
  AztecPaymentRequestContentTypeId: {},
}))
vi.mock("@obsidion/front-core", () => ({
  deriveBootstrapKey: vi.fn(),
  deriveKeyFromSecret: vi.fn(),
}))
vi.mock("../../../src/backend/xmtp/codecs", () => ({ xmtpCodecs: [] }))
vi.mock("../../../src/backend/xmtp/XmtpSigner", () => ({
  createBootstrapSigner: vi.fn(),
  createXmtpSignerFromSecret: vi.fn(),
}))
vi.mock("@/utils/logger", () => ({ logger: { warn: vi.fn() } }))

import { XmtpClientManager } from "../../../src/backend/xmtp/XmtpClientManager"

const messagingIdentity = { kind: "ETHEREUM", identifier: "0x1111111111111111111111111111111111111111" }
const bootstrapIdentity = { kind: "ETHEREUM", identifier: "0x2222222222222222222222222222222222222222" }
const peer = { peerInboxId: async () => "peer-inbox" } as Parameters<XmtpClientManager["getDmPeerAddresses"]>[0]

function managerWith(inboxStates: ReturnType<typeof vi.fn>): XmtpClientManager {
  return Object.assign(Object.create(XmtpClientManager.prototype), {
    client: { inboxStates },
  })
}

describe("XmtpClientManager.getDmPeerAddresses", () => {
  it("includes a bootstrap identity linked after the peer inbox was cached", async () => {
    const inboxStates = vi.fn(async (refresh: boolean) => [{
      identities: refresh
        ? [messagingIdentity, bootstrapIdentity, { kind: "PASSKEY", identifier: "passkey" }]
        : [messagingIdentity],
    }])

    expect(await managerWith(inboxStates).getDmPeerAddresses(peer)).toEqual([
      messagingIdentity.identifier,
      bootstrapIdentity.identifier,
    ])
    expect(inboxStates).toHaveBeenCalledWith(true, ["peer-inbox"])
  })

  it("excludes an identity revoked after the peer inbox was cached", async () => {
    const inboxStates = vi.fn(async (refresh: boolean) => [{
      identities: refresh ? [messagingIdentity] : [messagingIdentity, bootstrapIdentity],
    }])

    expect(await managerWith(inboxStates).getDmPeerAddresses(peer)).toEqual([
      messagingIdentity.identifier,
    ])
  })

  it("returns no identities if refreshing fails instead of trusting cached identities", async () => {
    const inboxStates = vi.fn(async (refresh: boolean) => {
      if (refresh) throw new Error("network unavailable")
      return [{ identities: [messagingIdentity, bootstrapIdentity] }]
    })

    expect(await managerWith(inboxStates).getDmPeerAddresses(peer)).toEqual([])
    expect(inboxStates).toHaveBeenCalledTimes(1)
  })
})
