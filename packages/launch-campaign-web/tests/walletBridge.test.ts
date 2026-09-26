import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { validateBridgeMessage } from "@obsidion/passkey-web"
import { FakePasskeyCeremony } from "../../passkey-web/test/support/fakePasskeyCeremony"
import {
  __setCeremonyForTests,
  __setPostureForTests,
  currentCampaignIdentity,
  selectCampaignIdentity,
} from "../src/registration/campaignAccount"
import { walletHandoffUrl, walletOrigin } from "../src/registration/handoff"
import {
  __resetWalletBridgeForTests,
  __walletBridgeAckedForTests as walletBridgeAcked,
  mountWalletBridge,
  openWalletHandoff,
  type BridgeHost,
} from "../src/registration/walletBridge"

type FakeFrame = HTMLIFrameElement & { fireLoad: () => void; posted: unknown[][] }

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
        setAttribute: (name: string, value: string) => void (attributes[name] = value),
        addEventListener: (type: string, fn: () => void) => void (listeners[type] = fn),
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
    addMessageListener: (listener) => void (onMessage = listener),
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

const ackLast = (frame: FakeFrame, ack: ReturnType<typeof fakeHost>["ack"]) =>
  ack({
    data: {
      v: 1,
      type: "handoff-ack",
      nonce: (frame.posted.at(-1)![0] as { nonce: string }).nonce,
    },
  })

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

/** Admission answers "known" for one bootstrap address only; the siwe/reserve endpoints go unhit. */
function stubKnownAdmission(knownAddress: string): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost:3000")
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        })
      if (url.pathname === "/api/admission/verify") {
        const { address } = JSON.parse(String(init?.body)) as { address: string }
        return address.toLowerCase() === knownAddress.toLowerCase()
          ? json({ status: "queued", queuePosition: 1 }, 200)
          : json({ statusCode: 404, statusMessage: "Unknown address" }, 404)
      }
      throw new Error(`unexpected fetch ${url.pathname}`)
    }),
  )
}

/** A create on a phone: a full identity with both candidate slots and a public key hint. */
async function createPhoneIdentity() {
  __setCeremonyForTests(new FakePasskeyCeremony({ manager: "gpm", route: "local" }))
  __setPostureForTests("phone")
  return selectCampaignIdentity("create", "alice")
}

/** A create on a security key from a laptop: the creation reports the key's transports. */
async function createKeyIdentity() {
  __setCeremonyForTests(
    new FakePasskeyCeremony({
      manager: "security-key",
      route: "cross-device",
      transports: ["usb"],
      backupEligible: false,
    }),
  )
  __setPostureForTests("laptop")
  return selectCampaignIdentity("create", "alice")
}

beforeEach(() => {
  installLocalStorage()
  __resetWalletBridgeForTests()
})
afterEach(() => {
  vi.unstubAllGlobals()
  __setCeremonyForTests(new FakePasskeyCeremony())
  __setPostureForTests(undefined)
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
    await createPhoneIdentity()
    vi.stubEnv("VITE_WALLET_URL", url)
    const { host, frames, opened } = fakeHost()
    expect(() => mountWalletBridge(host)).not.toThrow()
    expect(frames).toHaveLength(0)
    await openWalletHandoff("alice", false, host)
    expect(opened).toHaveLength(1)
    vi.unstubAllEnvs()
  })

  it("mounts for an https wallet", async () => {
    await createPhoneIdentity()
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
    await createPhoneIdentity()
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
  it("a click before the frame has loaded waits for its load and the wallet's ack, then leaves", async () => {
    await createPhoneIdentity()
    const { host, frames, opened, ack } = fakeHost()
    mountWalletBridge(host)
    const leaving = openWalletHandoff("alice", true, host)
    // Nothing yet: the frame is not there to receive it, and the page stays until it is.
    expect(frames[0].posted).toEqual([])
    expect(opened).toEqual([])

    frames[0].fireLoad()
    expect(frames[0].posted).toHaveLength(1)
    const [message, target] = frames[0].posted[0]
    expect(target).toBe(walletOrigin())
    expect(validateBridgeMessage(message, { rpId: "localhost" }).ok).toBe(true)
    expect(opened).toEqual([])
    ackLast(frames[0], ack)
    await leaving
    expect(opened).toEqual([walletHandoffUrl("alice", true)])
  })

  it("leaves at the deadline when the wallet never answers", async () => {
    await createPhoneIdentity()
    const { host, frames, opened } = fakeHost()
    mountWalletBridge(host)
    frames[0].fireLoad()
    await openWalletHandoff("alice", false, host, 5)
    expect(frames[0].posted).toHaveLength(1)
    expect(opened).toEqual([walletHandoffUrl("alice")])
  })

  it("still leaves for the wallet when the post itself throws", async () => {
    await createPhoneIdentity()
    const { host, frames, opened } = fakeHost()
    mountWalletBridge(host)
    frames[0].fireLoad()
    ;(frames[0].contentWindow as unknown as { postMessage: () => void }).postMessage = () => {
      throw new DOMException("closed", "InvalidStateError")
    }
    await expect(openWalletHandoff("alice", false, host)).resolves.toBeUndefined()
    expect(opened).toEqual([walletHandoffUrl("alice")])
  })

  it("leaves at once on a page with no identity", async () => {
    const { host, frames, opened } = fakeHost()
    mountWalletBridge(host)
    await openWalletHandoff("alice", false, host)
    expect(frames).toHaveLength(0)
    expect(opened).toEqual([walletHandoffUrl("alice")])
  })

  it("mounts the frame itself when no screen has, so a redirect still carries the material", async () => {
    await createPhoneIdentity()
    const { host, frames, opened, ack } = fakeHost()
    const leaving = openWalletHandoff("alice", false, host)
    expect(frames).toHaveLength(1)
    frames[0].fireLoad()
    ackLast(frames[0], ack)
    await leaving
    expect(frames[0].posted).toHaveLength(1)
    expect(opened).toEqual([walletHandoffUrl("alice")])
  })

  it("posts the ceremony's material to the wallet origin, then leaves once it is acknowledged", async () => {
    const identity = await createPhoneIdentity()
    const { host, frames, opened, order, ack } = fakeHost()
    mountWalletBridge(host)
    frames[0].fireLoad()
    const leaving = openWalletHandoff("alice", false, host)
    expect(order).toEqual(["post"])
    ackLast(frames[0], ack)
    await leaving

    expect(order).toEqual(["post", "open"])
    expect(opened).toEqual([walletHandoffUrl("alice")])
    const [message, target] = frames[0].posted[0] as [Record<string, unknown>, string]
    expect(target).toBe("http://localhost:5173")
    expect(message).toMatchObject({
      v: 1,
      type: "handoff-material",
      derivedAt: identity.derivedAt,
      rpId: "localhost",
      credentialId: identity.passkey.credentialId,
      pubkeyHex: identity.passkey.pubkeyHex,
      candidates: identity.candidates,
      slot: identity.slot,
    })
    expect(message.nonce).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
  })

  it("emits what the shared validator accepts with both slots", async () => {
    await createPhoneIdentity()
    const { host, frames } = fakeHost()
    mountWalletBridge(host)
    frames[0].fireLoad()
    void openWalletHandoff("alice", false, host, 5)
    const [message] = frames[0].posted[0] as [Record<string, unknown>]

    expect(validateBridgeMessage(message, { rpId: "localhost" })).toMatchObject({ ok: true })
    expect(Object.keys(message).sort()).toEqual(
      [
        "candidates",
        "credentialId",
        "derivedAt",
        "nonce",
        "pubkeyHex",
        "rpId",
        "slot",
        "type",
        "v",
      ].sort(),
    )
    expect(Object.keys(message.candidates as object).sort()).toEqual(["first", "second"])
  })

  it("posts a key's creation transports in the shared wire shape", async () => {
    await createKeyIdentity()
    const { host, frames } = fakeHost()
    mountWalletBridge(host)
    frames[0].fireLoad()
    void openWalletHandoff("alice", false, host, 5)
    const [message] = frames[0].posted[0] as [Record<string, unknown>]

    expect(message.transports).toEqual(["usb"])
    expect(validateBridgeMessage(message, { rpId: "localhost" })).toMatchObject({
      ok: true,
      message: { transports: ["usb"] },
    })
    expect(Object.keys(message).sort()).toEqual(
      [
        "candidates",
        "credentialId",
        "derivedAt",
        "nonce",
        "pubkeyHex",
        "rpId",
        "slot",
        "transports",
        "type",
        "v",
      ].sort(),
    )
  })

  it("posts nothing for a passkey whose public key this browser never saw", async () => {
    // Create to seed the credential, then forget the stored hint so the later assertion carries no
    // public key — the credential was, in effect, made elsewhere.
    const created = await createPhoneIdentity()
    localStorage.removeItem("lcw.passkey-hint")
    stubKnownAdmission(created.address)
    __setPostureForTests("phone")
    const entered = await selectCampaignIdentity("passkey", "alice")
    expect(entered.address).toBe(created.address)
    expect(entered.passkey.pubkeyHex).toBeUndefined()

    const { host, frames, opened } = fakeHost()
    __resetWalletBridgeForTests()
    mountWalletBridge(host)
    frames[0].fireLoad()
    await openWalletHandoff("alice", false, host)
    expect(frames[0].posted).toEqual([])
    expect(opened).toHaveLength(1)
  })

  it("takes the wallet's ack for its nonce only, and a second click posts a fresh nonce", async () => {
    await createPhoneIdentity()
    const { host, frames, ack } = fakeHost()
    mountWalletBridge(host)
    frames[0].fireLoad()
    void openWalletHandoff("alice", false, host, 5)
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

    void openWalletHandoff("alice", false, host, 5)
    const second = (frames[0].posted[1][0] as { nonce: string }).nonce
    expect(second).not.toBe(first)
    expect(walletBridgeAcked()).toBe(false)
    ack({ data: { v: 1, type: "handoff-ack", nonce: first } })
    expect(walletBridgeAcked()).toBe(false)
  })

  it("never puts the key in the hand-off URL", async () => {
    await createPhoneIdentity()
    const msk = currentCampaignIdentity()!.candidates.first!
    expect(walletHandoffUrl("alice", true)).not.toContain(msk.slice(2))
  })
})
