import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { validateBridgeMessage } from "../../web-wallet/src/bridge/protocol"
import validFixture from "../../web-wallet/src/bridge/fixtures/valid-first-only.json"
import {
  __setCeremonyForTests,
  currentCampaignIdentity,
  ensureCampaignIdentity,
} from "../src/registration/campaignAccount"
import { deriveCampaignMsk } from "../src/registration/campaignKeys"
import { walletHandoffUrl, walletOrigin } from "../src/registration/handoff"
import type { PasskeyCeremony } from "../src/registration/passkeyCeremony"
import {
  __resetWalletBridgeForTests,
  __walletBridgeAckedForTests as walletBridgeAcked,
  mountWalletBridge,
  openWalletHandoff,
  type BridgeHost,
} from "../src/registration/walletBridge"

const PRF = new Uint8Array(32).fill(7)
const CRED = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCde"
const PUBKEY = new Uint8Array(64).fill(0xab)

const ceremony: PasskeyCeremony = {
  create: async () => ({ credentialId: CRED, pubkey: PUBKEY, prfFirst: PRF }),
  assert: async () => ({
    credentialId: CRED,
    prfFirst: PRF,
    signatureDer: new Uint8Array(),
    authenticatorData: new Uint8Array(),
    clientDataJSON: new Uint8Array(),
  }),
}

type FakeFrame = HTMLIFrameElement & {
  fireLoad: () => void
  posted: unknown[][]
}

/** A DOM stand-in: one iframe, one message listener, one recorded open. */
function fakeHost() {
  const frames: FakeFrame[] = []
  let onMessage: ((event: MessageEvent) => void) | undefined
  const opened: string[] = []
  const order: string[] = []
  const host: BridgeHost = {
    createFrame: () => {
      const listeners: Record<string, () => void> = {}
      const posted: unknown[][] = []
      const attributes: Record<string, string> = {}
      const frame = {
        src: "",
        hidden: false,
        tabIndex: 0,
        attributes,
        setAttribute: (name: string, value: string) => {
          attributes[name] = value
        },
        addEventListener: (type: string, fn: () => void) => {
          listeners[type] = fn
        },
        contentWindow: {
          postMessage: (...args: unknown[]) => {
            posted.push(args)
            order.push("post")
          },
        },
        fireLoad: () => listeners.load?.(),
        posted,
      } as unknown as FakeFrame
      frames.push(frame)
      return frame
    },
    mount: vi.fn(),
    addMessageListener: (listener) => {
      onMessage = listener
    },
    open: (url) => {
      opened.push(url)
      order.push("open")
    },
  }
  const ack = (init: { origin?: string; source?: unknown; data: unknown }) =>
    onMessage?.({
      origin: init.origin ?? walletOrigin(),
      source: "source" in init ? init.source : frames[0]?.contentWindow,
      data: init.data,
    } as MessageEvent)
  return { host, frames, opened, order, ack }
}

function installLocalStorage(): void {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
  })
}

beforeEach(() => {
  installLocalStorage()
  __setCeremonyForTests(ceremony)
  __resetWalletBridgeForTests()
})
afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe("mountWalletBridge", () => {
  it.each([
    ["not a URL", "not a url"],
    ["plain http", "http://wallet.example"],
    ["a loopback address", "http://127.0.0.1:5173"],
    ["an opaque origin", "data:text/html,hi"],
    ["about:blank", "about:blank"],
  ])("mounts nothing, and throws nothing, when the wallet URL is %s", async (_name, url) => {
    await ensureCampaignIdentity("create", "alice")
    vi.stubEnv("VITE_WALLET_URL", url)
    const { host, frames, opened } = fakeHost()
    expect(() => mountWalletBridge(host)).not.toThrow()
    expect(frames).toHaveLength(0)
    // The deep link still opens, exactly as it did.
    openWalletHandoff("alice", false, host)
    expect(opened).toHaveLength(1)
    vi.unstubAllEnvs()
  })

  it("mounts for an https wallet", async () => {
    await ensureCampaignIdentity("create", "alice")
    vi.stubEnv("VITE_WALLET_URL", "https://wallet.staging.zk.money/")
    const { host, frames } = fakeHost()
    mountWalletBridge(host)
    expect(frames[0].src).toBe("https://wallet.staging.zk.money/bridge.html")
    vi.unstubAllEnvs()
  })

  it("mounts nothing on a page that derived no identity", () => {
    const { host, frames } = fakeHost()
    mountWalletBridge(host)
    expect(frames).toHaveLength(0)
    expect(host.mount).not.toHaveBeenCalled()
  })

  it("mounts one hidden frame of the wallet's bridge page, once", async () => {
    await ensureCampaignIdentity("create", "alice")
    const { host, frames } = fakeHost()
    mountWalletBridge(host)
    mountWalletBridge(host)
    expect(frames).toHaveLength(1)
    expect(frames[0].src).toBe("http://localhost:5173/bridge.html")
    expect(frames[0].hidden).toBe(true)
    expect(frames[0].tabIndex).toBe(-1)
    expect((frames[0] as unknown as { attributes: Record<string, string> }).attributes).toEqual({
      "aria-hidden": "true",
    })
    expect(host.mount).toHaveBeenCalledTimes(1)
  })
})

describe("openWalletHandoff", () => {
  it("opens the wallet as before when the frame has not loaded, posting nothing", async () => {
    await ensureCampaignIdentity("create", "alice")
    const { host, frames, opened } = fakeHost()
    mountWalletBridge(host)
    openWalletHandoff("alice", true, host)
    expect(frames[0].posted).toEqual([])
    expect(opened).toEqual([walletHandoffUrl("alice", true)])
  })

  it("still opens the wallet when the post itself throws", async () => {
    await ensureCampaignIdentity("create", "alice")
    const { host, frames, opened } = fakeHost()
    mountWalletBridge(host)
    frames[0].fireLoad()
    ;(frames[0].contentWindow as unknown as { postMessage: () => void }).postMessage = () => {
      throw new DOMException("closed", "InvalidStateError")
    }
    expect(() => openWalletHandoff("alice", false, host)).not.toThrow()
    expect(opened).toEqual([walletHandoffUrl("alice")])
  })

  it("opens the wallet as before on a page with no identity", () => {
    const { host, frames, opened } = fakeHost()
    mountWalletBridge(host)
    openWalletHandoff("alice", false, host)
    expect(frames).toHaveLength(0)
    expect(opened).toEqual([walletHandoffUrl("alice")])
  })

  it("posts the ceremony's material to the wallet origin, then opens, in one task", async () => {
    const identity = await ensureCampaignIdentity("create", "alice")
    const { host, frames, opened, order } = fakeHost()
    mountWalletBridge(host)
    frames[0].fireLoad()
    openWalletHandoff("alice", false, host)

    expect(order).toEqual(["post", "open"])
    expect(opened).toEqual([walletHandoffUrl("alice")])
    const [message, target] = frames[0].posted[0] as [Record<string, unknown>, string]
    expect(target).toBe("http://localhost:5173")
    expect(message).toMatchObject({
      v: 1,
      type: "handoff-material",
      derivedAt: identity.derivedAt,
      rpId: "localhost",
      credentialId: CRED,
      pubkeyHex: "ab".repeat(64),
      candidates: { first: deriveCampaignMsk(PRF) },
    })
    expect(message.nonce).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
  })

  it("emits what the wallet's validator accepts, shaped like its golden fixture", async () => {
    await ensureCampaignIdentity("create", "alice")
    const { host, frames } = fakeHost()
    mountWalletBridge(host)
    frames[0].fireLoad()
    openWalletHandoff("alice", false, host)
    const [message] = frames[0].posted[0] as [Record<string, unknown>]

    expect(validateBridgeMessage(message, { rpId: "localhost" })).toMatchObject({ ok: true })
    expect(Object.keys(message).sort()).toEqual(Object.keys(validFixture.message).sort())
    expect(Object.keys(message.candidates as object)).toEqual(
      Object.keys(validFixture.message.candidates),
    )
  })

  it("posts nothing for a passkey whose public key this browser never saw", async () => {
    // An assert-entry with no stored hint: the credential was made elsewhere.
    const identity = await ensureCampaignIdentity("passkey", "alice")
    expect(identity.passkey.pubkeyHex).toBeUndefined()
    const { host, frames, opened } = fakeHost()
    mountWalletBridge(host)
    frames[0].fireLoad()
    openWalletHandoff("alice", false, host)
    expect(frames[0].posted).toEqual([])
    expect(opened).toHaveLength(1)
  })

  it("takes the wallet's ack for its nonce only, and a second click posts a fresh nonce", async () => {
    await ensureCampaignIdentity("create", "alice")
    const { host, frames, ack } = fakeHost()
    mountWalletBridge(host)
    frames[0].fireLoad()
    openWalletHandoff("alice", false, host)
    const first = (frames[0].posted[0][0] as { nonce: string }).nonce

    ack({ origin: "https://evil.example", data: { v: 1, type: "handoff-ack", nonce: first } })
    expect(walletBridgeAcked()).toBe(false)
    ack({ data: { v: 1, type: "handoff-ack", nonce: "other" } })
    expect(walletBridgeAcked()).toBe(false)
    ack({ source: {}, data: { v: 1, type: "handoff-ack", nonce: first } })
    expect(walletBridgeAcked()).toBe(false)
    ack({ data: { v: 1, type: "handoff-material", nonce: first } })
    expect(walletBridgeAcked()).toBe(false)
    ack({ data: { v: 1, type: "handoff-ack", nonce: first } })
    expect(walletBridgeAcked()).toBe(true)

    openWalletHandoff("alice", false, host)
    const second = (frames[0].posted[1][0] as { nonce: string }).nonce
    expect(second).not.toBe(first)
    expect(walletBridgeAcked()).toBe(false)
    // A late ack for the first post no longer counts.
    ack({ data: { v: 1, type: "handoff-ack", nonce: first } })
    expect(walletBridgeAcked()).toBe(false)
  })

  it("never puts the key in the hand-off URL", async () => {
    await ensureCampaignIdentity("create", "alice")
    const msk = currentCampaignIdentity()!.candidates.first!
    expect(walletHandoffUrl("alice", true)).not.toContain(msk.slice(2))
  })
})
