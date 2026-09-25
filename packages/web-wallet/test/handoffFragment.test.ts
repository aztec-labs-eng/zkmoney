/**
 * The sealed hand-off's wallet half: the fragment leaves the URL, the key comes only from the
 * campaign's own frame, and only material that opens under it and validates is written.
 */
import { describe, expect, it, vi } from "vitest"
import { sealHandoff } from "@obsidion/passkey-web"
import {
  keyFromCampaign,
  receiveHandoffFragment,
  takeHandoffFragment,
  type KeyFrameHost,
} from "../src/bridge/fragment"

const CAMPAIGN = "https://launch.test.invalid"
const message = {
  v: 1,
  type: "handoff-material",
  nonce: "n-1",
  derivedAt: 1757000000000,
  rpId: "localhost",
  credentialId: "AbCdEfGhIjKlMnOpQrStUv",
  pubkeyHex: "ab".repeat(64),
  candidates: { first: `0x${"11".repeat(32)}` },
}

function fakeHost() {
  const frame = { contentWindow: {} as MessageEventSource, remove: vi.fn() }
  let listener: ((event: MessageEvent) => void) | undefined
  const host: KeyFrameHost = {
    mount: vi.fn(() => frame),
    addMessageListener: (l) => {
      listener = l
      return () => void (listener = undefined)
    },
  }
  const post = (data: unknown, origin = CAMPAIGN, source: unknown = frame.contentWindow) =>
    listener?.({ data, origin, source } as MessageEvent)
  return { host, frame, post, listening: () => listener !== undefined }
}

describe("takeHandoffFragment", () => {
  it("strips the fragment and returns the ciphertext; leaves other URLs alone", () => {
    history.replaceState(null, "", "/claim/alice?entry=passkey#h=abc")
    expect(takeHandoffFragment()).toBe("abc")
    expect(location.pathname + location.search + location.hash).toBe("/claim/alice?entry=passkey")
    history.replaceState(null, "", "/link#secret")
    expect(takeHandoffFragment()).toBeNull()
    expect(location.hash).toBe("#secret")
  })
})

describe("keyFromCampaign", () => {
  it("takes the key only from the campaign's own frame, then removes it", async () => {
    const { host, frame, post, listening } = fakeHost()
    const key = keyFromCampaign(CAMPAIGN, host)
    expect(host.mount).toHaveBeenCalledWith(`${CAMPAIGN}/handoff-key.html`)
    post({ v: 1, type: "handoff-key", key: "evil" }, "https://evil.test.invalid")
    post({ v: 1, type: "handoff-key", key: "evil" }, CAMPAIGN, {})
    post({ v: 1, type: "handoff-key", key: "k" })
    expect(await key).toBe("k")
    expect(frame.remove).toHaveBeenCalled()
    expect(listening()).toBe(false)
  })

  it("gives up on a frame that never answers", async () => {
    vi.useFakeTimers()
    const { host, frame } = fakeHost()
    const key = keyFromCampaign(CAMPAIGN, host)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await key).toBeNull()
    expect(frame.remove).toHaveBeenCalled()
    vi.useRealTimers()
  })
})

describe("receiveHandoffFragment", () => {
  const env = { campaignUrl: CAMPAIGN, rpId: "localhost" }

  it("writes the material the key opens", async () => {
    const { key, sealed } = await sealHandoff(message)
    const write = vi.fn(async () => {})
    expect(await receiveHandoffFragment(sealed, env, { key: async () => key, write })).toBe(true)
    expect(write).toHaveBeenCalledWith({
      v: 1,
      derivedAt: message.derivedAt,
      rpId: "localhost",
      credentialId: message.credentialId,
      pubkeyHex: `0x${message.pubkeyHex}`,
      candidates: message.candidates,
    })
  })

  it("writes nothing for a wrong key, another RP, or no campaign", async () => {
    const { sealed } = await sealHandoff(message)
    const other = await sealHandoff({ ...message, rpId: "wallet.example" })
    const write = vi.fn(async () => {})
    const wrongKey = (await sealHandoff(message)).key
    expect(await receiveHandoffFragment(sealed, env, { key: async () => wrongKey, write })).toBe(
      false,
    )
    expect(
      await receiveHandoffFragment(other.sealed, env, { key: async () => other.key, write }),
    ).toBe(false)
    expect(await receiveHandoffFragment(sealed, { ...env, campaignUrl: "" }, { write })).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })
})
