import { describe, expect, it } from "vitest"
import { parseNetwork, readEngineConfig } from "../src/app/config"
import { nativeHost } from "../src/platform/host"
import type { EngineState } from "../src/protocol"

describe("engine config", () => {
  it("names the sandbox when the build names no network, and drops empty settings", () => {
    const empty = { VITE_NETWORK: "", VITE_NODE_API_KEY: "" }
    expect(readEngineConfig(empty)).toEqual({ network: "sandbox" })
  })

  it.each(["sandbox", "testnet", "mainnet"])("accepts the %s network", (network) => {
    expect(parseNetwork(network)).toBe(network)
  })

  it("refuses a network it does not know", () => {
    expect(() => parseNetwork("devnet")).toThrowError(
      expect.objectContaining({ code: "config.invalid" }),
    )
  })
})

describe("native host", () => {
  it("is absent in a plain browser", () => {
    expect(nativeHost({})).toBeUndefined()
  })

  it("posts each state to the app's handler as JSON text", () => {
    const posted: { kind: string; body: string }[] = []
    const zkmEngine = {
      postMessage: (message: unknown) =>
        Promise.resolve(posted.push(message as (typeof posted)[0])),
    }
    const state: EngineState = { build: "b", network: "sandbox", wallet: "loading", threads: false }
    nativeHost({ webkit: { messageHandlers: { zkmEngine } } })!(state)
    expect(posted.map(({ kind, body }) => ({ kind, state: JSON.parse(body) }))).toEqual([
      { kind: "state", state },
    ])
  })
})
