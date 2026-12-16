// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { bytesToHex } from "@noble/hashes/utils"
import { describe, expect, it } from "vitest"
import { bindDigest, cardAuthPublicKey, deriveCardAuthKey } from "../../../src/engine/card/cardAuth"
import {
  openCardSession,
  type CardSessionDeps,
  type PasskeySigner,
} from "../../../src/engine/card/cardSession"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"

const MSK = Uint8Array.from({ length: 32 }, (_, i) => i + 1)
const SALT = Uint8Array.from([1, 2, 3, 4])
const ACCOUNT = "0x2a"

interface Call {
  method: string
  path: string
  auth: string | undefined
  body: string | undefined
}

/** A Card API that knows the account's key only after `/auth/bind`. */
function cardApi(bound: boolean) {
  const calls: Call[] = []
  let isBound = bound
  const server = { salt: SALT, epoch: 3 }
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname + new URL(url).search
    const headers = (init?.headers ?? {}) as Record<string, string>
    calls.push({
      method: init?.method ?? "GET",
      path,
      auth: headers["x-card-auth"],
      body: init?.body as string | undefined,
    })
    if (path.startsWith("/auth/salt"))
      return Response.json({ salt: bytesToHex(server.salt), epoch: server.epoch })
    if (path === "/auth/bind") {
      isBound = true
      return Response.json({ ok: true })
    }
    if (!isBound) return Response.json({ code: "NOT_BOUND" }, { status: 401 })
    if (path === "/config") return Response.json({ pca: "0xpca", rateCap: "10" })
    return Response.json({})
  }) as unknown as typeof fetch
  return {
    calls,
    fetch: fetchFn,
    /** A passkey change rotates the salt: the old key is no longer bound. */
    rotate(salt: Uint8Array, epoch: number) {
      server.salt = salt
      server.epoch = epoch
      isBound = false
    },
  }
}

function session(api: ReturnType<typeof cardApi>, over: Partial<CardSessionDeps> = {}) {
  const passkey: PasskeySigner = {
    publicKey: async () => ({ x: new Uint8Array(32).fill(1), y: new Uint8Array(32).fill(2) }),
    sign: async (challenge) => ({
      signature: challenge,
      authenticatorData: new Uint8Array([9]),
      clientDataJSON: new Uint8Array([8]),
    }),
  }
  return openCardSession({
    apiUrl: "https://card.test",
    fetch: api.fetch,
    now: () => 1_700_000_000_000,
    account: () => ACCOUNT,
    secretKey: async () => MSK,
    passkey: async () => passkey,
    accountInstance: async () => ({ address: ACCOUNT }),
    random: (n) => new Uint8Array(n).fill(4),
    chain: {
      vaultAt: async (index) => ({ address: `v${index}` }),
      exists: async (address) => address === "v0",
    },
    query: queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => Date.now(),
    }),
    ...over,
  })
}

describe("card session", () => {
  it("is unconfigured with no Card API URL, and calls nothing", async () => {
    const api = cardApi(true)
    const s = session(api, { apiUrl: undefined })
    expect(s.auth.get()).toEqual({ status: "unconfigured" })
    await expect(s.start()).resolves.toEqual({ status: "unconfigured" })
    expect(api.calls).toHaveLength(0)
  })

  it("starts ready when the Card API knows the derived key", async () => {
    const api = cardApi(true)
    const s = session(api)
    await expect(s.start()).resolves.toEqual({ status: "ready" })
    const signed = api.calls.find((c) => c.path === "/config")!
    expect(signed.auth?.startsWith(`${ACCOUNT}.1700000000.`)).toBe(true)
  })

  it("starts unbound when the Card API rejects the key", async () => {
    const s = session(cardApi(false))
    await expect(s.start()).resolves.toEqual({ status: "unbound" })
  })

  it("binds the derived key with a passkey signature over the bind digest", async () => {
    const api = cardApi(false)
    const s = session(api)
    await s.start()
    await s.bind()
    const bind = JSON.parse(api.calls.find((c) => c.path === "/auth/bind")!.body!)
    const authPubKey = cardAuthPublicKey(deriveCardAuthKey(MSK, SALT))
    expect(bind.authPubKey).toBe(authPubKey)
    expect(bind.epoch).toBe(3)
    // The fake passkey signs the challenge as its signature, so it shows what was asked of it.
    // The Card System's layout: the salt's hex text as UTF-8, and the epoch as an 8-byte big-endian nonce.
    const nonce = new Uint8Array(8)
    new DataView(nonce.buffer).setBigUint64(0, 3n)
    const digest = bindDigest({
      account: ACCOUNT,
      authPubKey,
      serverSalt: new TextEncoder().encode(bytesToHex(SALT)),
      nonce,
    })
    expect(bind.passkey.signature).toBe(
      btoa(String.fromCharCode(...digest))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, ""),
    )
    expect(bind.nonce).toBe(bytesToHex(nonce))
    expect(s.auth.get()).toEqual({ status: "ready" })
    // The next signed call carries a header.
    await s.api().config()
    expect(api.calls.filter((c) => c.path === "/config").at(-1)!.auth).toBeDefined()
  })

  it("binds again after a passkey change rotates the salt, with the new epoch and key", async () => {
    const api = cardApi(false)
    const s = session(api)
    await s.start()
    await s.bind()
    const rotated = Uint8Array.from([9, 9, 9, 9])
    api.rotate(rotated, 4)
    const again = session(api)
    await expect(again.start()).resolves.toEqual({ status: "unbound" })
    await again.bind()
    const binds = api.calls.filter((c) => c.path === "/auth/bind").map((c) => JSON.parse(c.body!))
    expect(binds[1].epoch).toBe(4)
    expect(binds[1].authPubKey).toBe(cardAuthPublicKey(deriveCardAuthKey(MSK, rotated)))
    expect(binds[1].authPubKey).not.toBe(binds[0].authPubKey)
    expect(again.auth.get()).toEqual({ status: "ready" })
  })

  it("refuses to start while the wallet is locked", async () => {
    const s = session(cardApi(true), { secretKey: async () => undefined })
    await expect(s.start()).rejects.toMatchObject({ code: "account.locked" })
  })

  it("finds the Vaults from the chain, and stops after the gap", async () => {
    const s = session(cardApi(true))
    const found = await s.vaults.read()
    expect(found.map((v) => v.address)).toEqual(["v0"])
  })
})
