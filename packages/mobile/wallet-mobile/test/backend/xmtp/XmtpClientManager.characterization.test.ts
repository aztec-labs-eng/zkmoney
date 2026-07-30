/**
 * Characterization tests for XmtpClientManager's SDK-neutral behavior: warm/cold
 * start choice + inboxId persistence, canMessage identity mapping, the typed
 * send paths, connect-back reachability gating, and cursor-read parameters.
 * Written against the pre-hoist manager; must stay green unchanged after the
 * shared core moves to front-core.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  AztecPaymentRequestContentTypeId,
  AztecSendTransferContentTypeId,
  ConnectBackContentTypeId,
} from "@obsidion/sdk"

const store = new Map<string, string>()
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (k: string) => store.get(k) ?? null),
    setItem: vi.fn(async (k: string, v: string) => {
      store.set(k, v)
    }),
    removeItem: vi.fn(async (k: string) => {
      store.delete(k)
    }),
  },
}))

const dm = { id: "dm-1", send: vi.fn(async () => "msg-1") }
const fakeClient = {
  inboxId: "inbox-1",
  installationId: "install-1",
  canMessage: vi.fn(async () => ({}) as Record<string, boolean>),
  inboxStates: vi.fn(async () => []),
  conversations: {
    sync: vi.fn(async () => {}),
    list: vi.fn(async () => []),
    findOrCreateDmWithIdentity: vi.fn(async () => dm),
    syncAllConversations: vi.fn(async () => ({ numEligible: 0, numSynced: 0 })),
    findConversation: vi.fn(async () => undefined),
    streamAllMessages: vi.fn(async () => {}),
    cancelStreamAllMessages: vi.fn(),
  },
}

vi.mock("@xmtp/react-native-sdk", () => {
  class PublicIdentity {
    constructor(
      public readonly identifier: string,
      public readonly kind: string,
    ) {}
  }
  return {
    PublicIdentity,
    Client: {
      create: vi.fn(async () => fakeClient),
      build: vi.fn(async () => fakeClient),
    },
  }
})

vi.mock("@obsidion/front-core", async () => {
  const real = await vi.importActual<Record<string, unknown>>("@obsidion/front-core")
  return {
    ...real,
    // Real derivation needs poseidon (native-backed in the mobile env); the key
    // bytes are opaque to the manager, so a fixed 32-byte key is equivalent.
    deriveKeyFromSecret: vi.fn(async () => new Uint8Array(32).fill(7)),
  }
})

import { Client } from "@xmtp/react-native-sdk"
import { XmtpClientManager } from "../../../src/backend/xmtp/XmtpClientManager"

const SECRET = { toBigInt: () => 0x1d2e6d495f21b28eb37e21e0dbbbd45dcn } as never

function freshManager(): XmtpClientManager {
  ;(XmtpClientManager as unknown as { instance: null }).instance = null
  return XmtpClientManager.getInstance("local")
}

beforeEach(() => {
  store.clear()
  vi.clearAllMocks()
})

describe("XmtpClientManager start paths", () => {
  it("cold-starts via Client.create when no inboxId is cached, then persists it", async () => {
    const manager = freshManager()
    const client = await manager.ensureClient(SECRET)

    expect(client).toBe(fakeClient)
    expect(Client.create).toHaveBeenCalledTimes(1)
    expect(Client.build).not.toHaveBeenCalled()
    expect(store.get("xmtp.v2.inboxId")).toBe("inbox-1")
    const createOpts = vi.mocked(Client.create).mock.calls[0][1] as Record<string, unknown>
    expect(createOpts.env).toBe("local")
    expect(createOpts.dbEncryptionKey).toEqual(new Uint8Array(32).fill(7))
    expect(Array.isArray(createOpts.codecs)).toBe(true)
    expect(manager.getState()).toMatchObject({ status: "ready", inboxId: "inbox-1" })
    expect(manager.getState().xmtpAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)
  })

  it("warm-starts via Client.build with the cached inboxId and re-persists it", async () => {
    store.set("xmtp.v2.inboxId", "inbox-cached")
    const manager = freshManager()
    await manager.ensureClient(SECRET)

    expect(Client.create).not.toHaveBeenCalled()
    expect(Client.build).toHaveBeenCalledTimes(1)
    const [identity, opts, inboxId] = vi.mocked(Client.build).mock.calls[0] as unknown as [
      { identifier: string; kind: string },
      Record<string, unknown>,
      string,
    ]
    expect(identity.kind).toBe("ETHEREUM")
    expect(identity.identifier).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(opts.env).toBe("local")
    expect(inboxId).toBe("inbox-cached")
    expect(store.get("xmtp.v2.inboxId")).toBe("inbox-1")
  })

  it("shares one in-flight initialization across concurrent ensureClient calls", async () => {
    const manager = freshManager()
    const [a, b] = await Promise.all([manager.ensureClient(SECRET), manager.ensureClient(SECRET)])
    expect(a).toBe(fakeClient)
    expect(b).toBe(fakeClient)
    expect(Client.create).toHaveBeenCalledTimes(1)
  })

  it("initialization failure lands on error state and resolves null", async () => {
    vi.mocked(Client.create).mockRejectedValueOnce(new Error("network down"))
    const manager = freshManager()
    const client = await manager.ensureClient(SECRET)
    expect(client).toBeNull()
    expect(manager.getState()).toMatchObject({ status: "error", error: "network down" })
  })
})

describe("XmtpClientManager messaging", () => {
  async function readyManager(): Promise<XmtpClientManager> {
    const manager = freshManager()
    await manager.ensureClient(SECRET)
    return manager
  }

  it("canMessage maps addresses to ETHEREUM identities and returns the SDK map verbatim", async () => {
    const manager = await readyManager()
    fakeClient.canMessage.mockResolvedValueOnce({ "0xabc": true, "0xdef": false })
    const result = await manager.canMessage(["0xABC", "0xDEF"])
    expect(result).toEqual({ "0xabc": true, "0xdef": false })
    const identities = fakeClient.canMessage.mock.calls[0][0] as unknown as Array<{
      identifier: string
      kind: string
    }>
    expect(identities.map((i) => [i.identifier, i.kind])).toEqual([
      ["0xABC", "ETHEREUM"],
      ["0xDEF", "ETHEREUM"],
    ])
  })

  it("sendTransfer opens the DM and sends with the transfer content type", async () => {
    const manager = await readyManager()
    const content = { fake: "transfer" } as never
    const id = await manager.sendTransfer("0xpeer", content)
    expect(id).toBe("msg-1")
    expect(dm.send).toHaveBeenCalledWith(content, { contentType: AztecSendTransferContentTypeId })
  })

  it("sendRequest sends with the payment-request content type", async () => {
    const manager = await readyManager()
    const content = { kind: "announce" } as never
    await manager.sendRequest("0xpeer", content)
    expect(dm.send).toHaveBeenCalledWith(content, { contentType: AztecPaymentRequestContentTypeId })
  })

  it("sendConnectBack short-circuits unreachable peers without opening a DM", async () => {
    const manager = await readyManager()
    fakeClient.canMessage.mockResolvedValueOnce({})
    const result = await manager.sendConnectBack("0xPeer", { version: 1, uuid: "u-1" })
    expect(result).toEqual({ ok: false, reason: "recipient-not-reachable" })
    expect(fakeClient.conversations.findOrCreateDmWithIdentity).not.toHaveBeenCalled()
  })

  it("sendConnectBack accepts reachability keyed by lowercased address", async () => {
    const manager = await readyManager()
    fakeClient.canMessage.mockResolvedValueOnce({ "0xpeer": true })
    const result = await manager.sendConnectBack("0xPEER", { version: 1, uuid: "u-2" })
    expect(result).toEqual({ ok: true, messageId: "msg-1" })
    expect(dm.send).toHaveBeenCalledWith(
      { version: 1, uuid: "u-2" },
      { contentType: ConnectBackContentTypeId },
    )
  })

  it("sendConnectBack also accepts reachability keyed by the exact address", async () => {
    const manager = await readyManager()
    fakeClient.canMessage.mockResolvedValueOnce({ "0xPEER": true })
    const result = await manager.sendConnectBack("0xPEER", { version: 1, uuid: "u-3" })
    expect(result).toEqual({ ok: true, messageId: "msg-1" })
  })
})

describe("XmtpClientManager cursor reads", () => {
  async function readyManager(): Promise<XmtpClientManager> {
    const manager = freshManager()
    await manager.ensureClient(SECRET)
    return manager
  }

  const conversation = {
    sync: vi.fn(async () => {}),
    messages: vi.fn(async () => ["m"]),
  } as never

  it("messagesAfter syncs the conversation then reads ascending after the numeric cursor", async () => {
    const manager = await readyManager()
    const result = await manager.messagesAfter(conversation, 123n, 50)
    expect(result).toEqual(["m"])
    const conv = conversation as { sync: ReturnType<typeof vi.fn>; messages: ReturnType<typeof vi.fn> }
    expect(conv.sync).toHaveBeenCalledTimes(1)
    expect(conv.messages).toHaveBeenCalledWith({ direction: "ASCENDING", afterNs: 123, limit: 50 })
  })

  it("messagesAfterLocal reads without a per-conversation sync", async () => {
    const manager = await readyManager()
    const conv = conversation as { sync: ReturnType<typeof vi.fn>; messages: ReturnType<typeof vi.fn> }
    conv.sync.mockClear()
    conv.messages.mockClear()
    await manager.messagesAfterLocal(conversation, 7, undefined)
    expect(conv.sync).not.toHaveBeenCalled()
    expect(conv.messages).toHaveBeenCalledWith({ direction: "ASCENDING", afterNs: 7, limit: undefined })
  })

  it("syncAllConversations defaults to the allowed+unknown consent set", async () => {
    const manager = await readyManager()
    await manager.syncAllConversations()
    expect(fakeClient.conversations.syncAllConversations).toHaveBeenCalledWith([
      "allowed",
      "unknown",
    ])
  })
})
