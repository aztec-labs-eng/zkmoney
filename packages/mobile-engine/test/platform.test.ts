import { describe, expect, it } from "vitest"
import { readEngineConfig, refuseScreeningKey } from "../src/app/config"
import { nativeHost, nativeSign } from "../src/platform/host"
import type { EngineState } from "../src/protocol"

describe("engine config", () => {
  it("names the sandbox when the build names no network, and drops empty settings", () => {
    const empty = { VITE_NETWORK: "", VITE_L1_RPC_URL: "", VITE_NODE_API_KEY: "" }
    expect(readEngineConfig(empty)).toEqual({ network: "sandbox" })
  })

  it("takes the web wallet's Predicate settings, and never reads the key", () => {
    const settings = {
      VITE_PREDICATE_VERIFICATION_HASH: "x-managed-policy-abc",
      VITE_PREDICATE_CHAIN: "ethereum",
      VITE_PREDICATE_BASE_URL: "https://wallet.example/svc/predicate",
    }
    const env = new Proxy<Record<string, string>>(
      { ...settings, VITE_PREDICATE_API_KEY: "key" },
      {
        get(target, name) {
          if (name === "VITE_PREDICATE_API_KEY") throw new Error("the page read the key")
          return Reflect.get(target, name)
        },
      },
    )
    expect(readEngineConfig(env).predicate).toEqual(settings)
  })

  it("refuses a build that sets the Predicate key, which the page would ship", () => {
    expect(() => refuseScreeningKey({ VITE_PREDICATE_API_KEY: "key" })).toThrow(
      /VITE_PREDICATE_API_KEY/,
    )
    expect(() => refuseScreeningKey({ VITE_PREDICATE_CHAIN: "ethereum" })).not.toThrow()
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
    const state: EngineState = {
      protocol: 1,
      build: "b",
      network: "sandbox",
      wallet: "loading",
      threads: false,
      prover: "wasm",
    }
    nativeHost({ webkit: { messageHandlers: { zkmEngine } } })!(state)
    expect(posted.map(({ kind, body }) => ({ kind, state: JSON.parse(body) }))).toEqual([
      { kind: "state", state },
    ])
  })
})

describe("native signer", () => {
  const SIGNATURE = { authenticatorData: "aa", clientDataJSON: "7b7d", signature: "30" }
  const asked = (reply: string) => {
    const posted: unknown[] = []
    const zkmEngine = {
      postMessage: (message: unknown) => (posted.push(message), Promise.resolve(reply)),
    }
    return { posted, sign: nativeSign({ webkit: { messageHandlers: { zkmEngine } } })! }
  }

  it("is absent in a plain browser", () => {
    expect(nativeSign({})).toBeUndefined()
  })

  it.each([
    { name: "the passkey's signature", reply: JSON.stringify(SIGNATURE), answer: SIGNATURE },
    { name: "nothing when the sheet was closed", reply: "null", answer: undefined },
  ])("sends the app the hash as hex and gives back $name", async ({ reply, answer }) => {
    const { posted, sign } = asked(reply)
    expect(await sign(new Uint8Array([0, 255, 16]))).toEqual(answer)
    expect(posted).toEqual([{ kind: "sign", body: "00ff10" }])
  })
})
