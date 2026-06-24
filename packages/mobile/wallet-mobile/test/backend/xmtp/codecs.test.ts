/**
 * Unit 3 — register the connect-back codec + `sendConnectBack`.
 *
 * Two surfaces under test:
 *   1. The codec registry (`xmtpCodecs`) includes the connect-back codec, so
 *      `Client.create` / `Client.build` (both pass `xmtpCodecs`) can encode and
 *      decode `obsidion.xyz/connect-back:1.0`.
 *   2. `XmtpClientManager.sendConnectBack` checks reachability first, then
 *      `findOrCreateDm` + `dm.send` with the connect-back content type — and
 *      returns a not-reachable result (no throw) when `canMessage` is false.
 *
 * `@xmtp/react-native-sdk` and AsyncStorage are mocked so the manager's import
 * graph resolves under Node without the RN runtime. `@obsidion/sdk` resolves to
 * source via the vitest alias, so the real codec / content-type ids are used.
 */

import { describe, it, expect, vi, beforeEach } from "vitest"

import { ConnectBackContentTypeId } from "@obsidion/sdk"

// ── Mocks for the manager's native imports ──────────────────────────────────

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {}),
  },
}))

// PublicIdentity is constructed inside findOrCreateDm/canMessage; a passthrough
// stub is enough. Client.create/build are never reached in these tests (we
// inject a fake client directly), so they're simple no-op stubs.
vi.mock("@xmtp/react-native-sdk", () => ({
  Client: { create: vi.fn(), build: vi.fn() },
  PublicIdentity: class {
    constructor(
      public identifier: string,
      public kind: string,
    ) {}
  },
}))

import { xmtpCodecs, connectBackCodec } from "../../../src/backend/xmtp/codecs"
import { XmtpClientManager } from "../../../src/backend/xmtp/XmtpClientManager"

// ── Codec registry ──────────────────────────────────────────────────────────

describe("xmtpCodecs registry", () => {
  it("includes the connect-back codec", () => {
    expect(xmtpCodecs).toContain(connectBackCodec)
  })

  it("registers a codec whose content type renders obsidion.xyz/connect-back:1.0", () => {
    const found = xmtpCodecs.find(
      (c) => String((c as any).contentType) === "obsidion.xyz/connect-back:1.0",
    )
    expect(found).toBeDefined()
  })

  it("round-trips a connect-back payload through the registered codec", () => {
    const encoded = connectBackCodec.encode({ version: 1, uuid: "abc-123" })
    const decoded = connectBackCodec.decode(encoded as any)
    expect(decoded).toEqual({ version: 1, uuid: "abc-123" })
  })
})

// ── sendConnectBack ──────────────────────────────────────────────────────────

/**
 * Build a fake XMTP client exposing only the surface `sendConnectBack` touches:
 * `canMessage` and `conversations.findOrCreateDmWithIdentity`.
 */
function makeFakeClient(opts: {
  reachable: boolean
  send?: ReturnType<typeof vi.fn>
}) {
  const send = opts.send ?? vi.fn(async () => "msg-connectback-1")
  const dm = { id: "dm-1", send }
  return {
    client: {
      canMessage: vi.fn(async (identities: any[]) => {
        const map: Record<string, boolean> = {}
        for (const id of identities) map[id.identifier.toLowerCase()] = opts.reachable
        return map
      }),
      conversations: {
        findOrCreateDmWithIdentity: vi.fn(async () => dm),
      },
    },
    dm,
    send,
  }
}

function managerWithClient(client: unknown): XmtpClientManager {
  const manager = new (XmtpClientManager as any)("dev") as XmtpClientManager
  // Inject the fake client + ready-ish state (no public setter on the singleton).
  ;(manager as any).client = client
  ;(manager as any).state = { status: "ready", inboxId: "inbox-self" }
  return manager
}

describe("XmtpClientManager.sendConnectBack", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("calls findOrCreateDm + dm.send with the connect-back content type and returns ok", async () => {
    const fake = makeFakeClient({ reachable: true })
    const manager = managerWithClient(fake.client)

    const result = await manager.sendConnectBack("0xPeer", { version: 1, uuid: "uuid-42" })

    expect(result).toEqual({ ok: true, messageId: "msg-connectback-1" })
    expect(fake.client.conversations.findOrCreateDmWithIdentity).toHaveBeenCalledTimes(1)
    expect(fake.send).toHaveBeenCalledTimes(1)

    const [sentContent, sentOpts] = fake.send.mock.calls[0]
    expect(sentContent).toEqual({ version: 1, uuid: "uuid-42" })
    expect(sentOpts).toEqual({ contentType: ConnectBackContentTypeId })
  })

  it("returns a not-reachable result (no throw, no send) when canMessage is false", async () => {
    const fake = makeFakeClient({ reachable: false })
    const manager = managerWithClient(fake.client)

    const result = await manager.sendConnectBack("0xUnreachable", { version: 1, uuid: "uuid-7" })

    expect(result).toEqual({ ok: false, reason: "recipient-not-reachable" })
    expect(fake.client.conversations.findOrCreateDmWithIdentity).not.toHaveBeenCalled()
    expect(fake.send).not.toHaveBeenCalled()
  })
})
