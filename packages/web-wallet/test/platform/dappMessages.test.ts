/**
 * The gate in front of the wallet-sdk's iframe handler: a session's messages come from the embedding
 * window and from the origin its discovery came from, or the handler never sees them.
 */
import { WalletMessageType as T } from "@aztec-labs/wallet-sdk/types"
import { DappMessageGate, guardDappMessages } from "../../src/platform/dappMessages"

const DAPP = "https://app.example"
const OTHER = "https://other.example"
const ID = "req-1"

const from = (origin: string, data: unknown, fromEmbedder = true) => ({
  origin,
  fromEmbedder,
  data,
})

function discovered() {
  const gate = new DappMessageGate()
  expect(gate.admits(from(DAPP, { type: T.DISCOVERY, requestId: ID, appId: "app" }))).toBe(true)
  return gate
}

describe("DappMessageGate", () => {
  it("admits a session's own messages from its origin", () => {
    const gate = discovered()
    expect(gate.admits(from(DAPP, { type: T.KEY_EXCHANGE_REQUEST, requestId: ID }))).toBe(true)
    for (const type of [T.SECURE_MESSAGE, T.PING, T.DISCONNECT])
      expect(gate.admits(from(DAPP, { type, sessionId: ID }))).toBe(true)
  })

  it("refuses a key exchange from another origin than the discovery's", () => {
    const gate = discovered()
    expect(gate.admits(from(OTHER, { type: T.KEY_EXCHANGE_REQUEST, requestId: ID }))).toBe(false)
  })

  it("refuses a session's messages and a disconnect from another origin", () => {
    const gate = discovered()
    for (const type of [T.SECURE_MESSAGE, T.PING, T.DISCONNECT])
      expect(gate.admits(from(OTHER, { type, sessionId: ID }))).toBe(false)
  })

  it("refuses every message from a window other than the embedding one", () => {
    const gate = new DappMessageGate()
    expect(gate.admits(from(DAPP, { type: T.DISCOVERY, requestId: ID }, false))).toBe(false)
    const known = discovered()
    expect(known.admits(from(DAPP, { type: T.SECURE_MESSAGE, sessionId: ID }, false))).toBe(false)
  })

  it("refuses a second discovery under a known id, and ids it forgot", () => {
    const gate = discovered()
    expect(gate.admits(from(OTHER, { type: T.DISCOVERY, requestId: ID }))).toBe(false)
    gate.forget(ID)
    expect(gate.admits(from(DAPP, { type: T.SECURE_MESSAGE, sessionId: ID }))).toBe(false)
  })

  it("refuses unknown and malformed messages", () => {
    const gate = discovered()
    expect(gate.admits(from(DAPP, "text"))).toBe(false)
    expect(gate.admits(from(DAPP, { type: "other", sessionId: ID }))).toBe(false)
    expect(gate.admits(from(DAPP, { type: T.SECURE_MESSAGE, sessionId: 1 }))).toBe(false)
  })
})

describe("guardDappMessages", () => {
  it("stops a refused message before a listener the page added later", () => {
    const frame = document.createElement("iframe")
    document.body.append(frame)
    const inner = frame.contentWindow!
    const seen: string[] = []
    const unguard = guardDappMessages(inner, new DappMessageGate())
    inner.addEventListener("message", (e) => seen.push((e.data as { requestId: string }).requestId))
    const post = (requestId: string, source: Window) =>
      inner.dispatchEvent(
        new (inner as unknown as typeof globalThis).MessageEvent("message", {
          origin: DAPP,
          source,
          data: { type: T.DISCOVERY, requestId },
        }),
      )
    post("from-embedder", inner.parent)
    post("from-elsewhere", inner)
    unguard()
    frame.remove()
    expect(seen).toEqual(["from-embedder"])
  })
})
