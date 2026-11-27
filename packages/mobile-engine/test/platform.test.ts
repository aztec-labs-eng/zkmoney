import { describe, expect, it } from "vitest"
import { bootWallet } from "../src/app/boot"
import { readEngineConfig } from "../src/app/config"
import {
  nativeHold,
  nativeHost,
  nativeKeeper,
  nativeL1,
  nativeSign,
  nativeStoreKey,
} from "../src/platform/host"
import { providerL1Wallet } from "../src/platform/l1Wallet"
import type { EngineState, KeptAccount } from "../src/protocol"

describe("engine config", () => {
  it("names the sandbox when the build names no network, and drops empty settings", () => {
    const empty = { VITE_NETWORK: "", VITE_L1_RPC_URL: "", VITE_NODE_API_KEY: "" }
    expect(readEngineConfig(empty)).toEqual({ network: "sandbox" })
  })
})

describe("wallet boot", () => {
  it("refuses to open the page's data without the app's store key, off the sandbox", async () => {
    const config = { network: "testnet", profileUrl: "https://config.test/profile.json" }
    const page = { now: Date.now, payment: { hear: () => {} } } as never
    await expect(bootWallet(config, page, {})).rejects.toMatchObject({ code: "config.invalid" })
  })
})

describe("native host", () => {
  it("is absent in a plain browser", () => {
    expect(nativeHost({})).toBeUndefined()
    expect(nativeHold({})).toBeUndefined()
  })

  it("tells the app when the page's work begins and when the last of it ends", () => {
    const posted: unknown[] = []
    const zkmEngine = { postMessage: (message: unknown) => Promise.resolve(posted.push(message)) }
    const hold = nativeHold({ webkit: { messageHandlers: { zkmEngine } } })!
    hold(true)
    hold(false)
    expect(posted).toEqual([
      { kind: "work", body: "start" },
      { kind: "work", body: "end" },
    ])
  })

  it("posts each state to the app's handler as JSON text", () => {
    const posted: { kind: string; body: string }[] = []
    const zkmEngine = {
      postMessage: (message: unknown) =>
        Promise.resolve(posted.push(message as (typeof posted)[0])),
    }
    const state: EngineState = {
      protocol: 7,
      build: "b",
      network: "sandbox",
      wallet: "loading",
      threads: false,
      prover: "wasm",
      prefs: { hideBalances: false, biometricUnlock: true },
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

describe("native store key", () => {
  const KEY = "00".repeat(31) + "ff"
  const asked = (reply: unknown) => {
    const posted: unknown[] = []
    const zkmEngine = {
      postMessage: (message: unknown) => (posted.push(message), Promise.resolve(reply)),
    }
    return { posted, key: nativeStoreKey({ webkit: { messageHandlers: { zkmEngine } } })! }
  }

  it("is absent in a plain browser", () => {
    expect(nativeStoreKey({})).toBeUndefined()
  })

  it("reads the app's key as 32 bytes", async () => {
    const { posted, key } = asked(KEY)
    expect(Buffer.from(await key.read()).toString("hex")).toBe(KEY)
    expect(posted).toEqual([{ kind: "storeKey" }])
  })

  it.each([
    { name: "a short key", reply: "ff".repeat(31) },
    { name: "text that is not hex", reply: "zz".repeat(32) },
    { name: "no text", reply: null },
  ])("refuses $name", async ({ reply }) => {
    await expect(asked(reply).key.read()).rejects.toMatchObject({ code: "invariant" })
  })

  it("asks the app to forget its key", async () => {
    const { posted, key } = asked(null)
    await key.forget()
    expect(posted).toEqual([{ kind: "forgetStoreKey" }])
  })
})

describe("native keeper", () => {
  const KEPT: KeptAccount = {
    version: 1,
    msk: `0x${"0a".repeat(32)}`,
    address: `0x${"1f".repeat(32)}`,
    pubkeyHex: "ab".repeat(64),
    passkeys: ["ab".repeat(64)],
    tag: "ada",
    credentialId: "id",
  }
  const asked = () => {
    const posted: unknown[] = []
    const zkmEngine = {
      postMessage: (message: unknown) => (posted.push(message), Promise.resolve(null)),
    }
    return { posted, keeper: nativeKeeper({ webkit: { messageHandlers: { zkmEngine } } })! }
  }

  it("is absent in a plain browser", () => {
    expect(nativeKeeper({})).toBeUndefined()
  })

  it("hands the account to the app as JSON text, and asks it to forget the account", async () => {
    const { posted, keeper } = asked()
    await keeper.keep(KEPT)
    await keeper.forget()
    expect(posted).toEqual([
      { kind: "keepAccount", body: JSON.stringify(KEPT) },
      { kind: "forgetAccount" },
    ])
  })

  it("rejects when the app keeps none", async () => {
    const refused = new Error("the phone has no screen lock")
    const zkmEngine = { postMessage: () => Promise.reject(refused) }
    const keeper = nativeKeeper({ webkit: { messageHandlers: { zkmEngine } } })!
    await expect(keeper.keep(KEPT)).rejects.toBe(refused)
  })
})

describe("native wallet", () => {
  const wallet = (reply: object) => {
    const posted: unknown[] = []
    const zkmEngine = {
      postMessage: (message: unknown) => (
        posted.push(message), Promise.resolve(JSON.stringify(reply))
      ),
    }
    return { posted, l1: nativeL1({ webkit: { messageHandlers: { zkmEngine } } })! }
  }

  it("is absent in a plain browser", () => {
    expect(nativeL1({})).toBeUndefined()
  })

  it("sends the app each request and gives back the wallet's result", async () => {
    const { posted, l1 } = wallet({ result: "0x1" })
    await expect(l1.request({ method: "eth_chainId" })).resolves.toBe("0x1")
    expect(posted).toEqual([{ kind: "l1", body: JSON.stringify({ method: "eth_chainId" }) }])
  })

  it("throws the wallet's refusal so the engine reads it as one", async () => {
    const { l1 } = wallet({ error: { code: 4001, message: "User rejected" } })
    const error = await l1.request({ method: "eth_chainId" }).catch((e: unknown) => e)
    expect(providerL1Wallet(l1).isRejection(error)).toBe(true)
  })
})
