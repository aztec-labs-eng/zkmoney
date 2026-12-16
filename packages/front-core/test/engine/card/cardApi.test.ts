import { p256 } from "@noble/curves/p256"
import { describe, expect, it } from "vitest"
import { requestDigest } from "../../../src/engine/card/cardAuth"
import { createCardApi, parseSummary } from "../../../src/engine/card/cardApi"
import { WalletError } from "../../../src/engine/errors"

const ACCOUNT = "0x2a"
const KEY = new Uint8Array(32).fill(5)

interface Seen {
  url: string
  method: string
  headers: Record<string, string>
  body: string | undefined
}

/** A fetch that records each request and answers from `answer`. */
function fakeFetch(answer: (seen: Seen) => { status?: number; json?: unknown }) {
  const seen: Seen[] = []
  const fetchFn = async (url: string | URL | Request, init?: RequestInit) => {
    const entry: Seen = {
      url: String(url),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body as string | undefined,
    }
    seen.push(entry)
    const { status = 200, json = {} } = answer(entry)
    return new Response(JSON.stringify(json), { status })
  }
  return { fetch: fetchFn as typeof fetch, seen }
}

const api = (answer: Parameters<typeof fakeFetch>[0], key: Uint8Array | "none" = KEY) => {
  const f = fakeFetch(answer)
  return {
    seen: f.seen,
    api: createCardApi({
      baseUrl: "https://card.test/",
      account: () => ACCOUNT,
      fetch: f.fetch,
      now: () => 1_700_000_000_000,
      authKey: async () => (key === "none" ? undefined : key),
    }),
  }
}

describe("card API requests", () => {
  it("signs each call with the card auth key, over the path and the body", async () => {
    const { api: client, seen } = api(() => ({ json: { card: { id: "c1", last4: "4821" } } }))
    await client.issue("0xvault")
    const call = seen[0]!
    expect(call.url).toBe("https://card.test/cards/issue")
    const [account, ts, sig] = call.headers["x-card-auth"]!.split(".")
    expect(account).toBe(ACCOUNT)
    expect(ts).toBe("1700000000")
    const raw = Uint8Array.from(atob(sig!.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
      c.charCodeAt(0),
    )
    const digest = requestDigest({
      method: "POST",
      path: "/cards/issue",
      body: call.body ?? "",
      ts: 1_700_000_000,
    })
    expect(p256.verify(raw, digest, p256.getPublicKey(KEY))).toBe(true)
  })

  it("sends no auth header to the salt and bind routes", async () => {
    const { api: client, seen } = api(() => ({ json: { salt: "0707", epoch: 2 } }))
    const salt = await client.salt()
    await client.bind({
      account: ACCOUNT,
      authPubKey: "04",
      epoch: 2,
      nonce: "00",
      passkey: {
        publicKeyX: "",
        publicKeyY: "",
        authenticatorData: "",
        clientDataJSON: "",
        signature: "",
      },
      accountInstance: {},
    })
    expect(salt).toEqual({ salt: new Uint8Array([7, 7]), epoch: 2 })
    expect(seen.map((s) => s.headers["x-card-auth"])).toEqual([undefined, undefined])
  })

  it("refuses a signed call while no auth key exists", async () => {
    const { api: client, seen } = api(() => ({}), "none")
    await expect(client.cards()).rejects.toMatchObject({ code: "card.unbound" })
    expect(seen).toHaveLength(0)
  })
})

describe("card API errors", () => {
  it("turns a 501 into card.unavailable with the API code", async () => {
    const { api: client } = api(() => ({ status: 501, json: { code: "KYC_NOT_AVAILABLE" } }))
    await expect(client.tier2("kyc")).rejects.toMatchObject({
      code: "card.unavailable",
      detail: "KYC_NOT_AVAILABLE",
    })
  })

  it("turns a 409 into card.refused with its reason", async () => {
    const { api: client } = api(() => ({ status: 409, json: { reason: "BUFFER" } }))
    const error = await client.cosignWithdraw("0xv", 1n).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(WalletError)
    expect(error).toMatchObject({ code: "card.refused", data: { reason: "BUFFER" } })
  })

  it("turns a transport failure into card.apiFailed", async () => {
    const client = createCardApi({
      baseUrl: "https://card.test",
      account: () => ACCOUNT,
      fetch: (async () => {
        throw new TypeError("offline")
      }) as typeof fetch,
      now: () => 0,
      authKey: async () => KEY,
    })
    await expect(client.cards()).rejects.toMatchObject({ code: "card.apiFailed" })
  })

  it("reads a missing application as none", async () => {
    const { api: client } = api(() => ({ status: 404, json: { code: "NOT_FOUND" } }))
    await expect(client.application()).resolves.toEqual({ status: "none", canCorrect: false })
  })
})

describe("card API shapes", () => {
  it("reads a Vault summary with bigint amounts and known block reasons", () => {
    const summary = parseSummary({
      available: "412600000000000000000",
      final: "450000000000000000000",
      backing: "37400000000000000000",
      owed: "0",
      buffer: "50000000000000000000",
      withdrawable: "300000000000000000000",
      pendingDeposits: [{ amount: "50000000000000000000", availableAt: 1700000500 }],
      reasons: ["buffer", "pending_deposit", "something_new"],
      caps: { perTxn: "1000", perDay: "5000" },
      pendingCaps: { perTxn: "2000", perDay: "6000", from: 1700001000 },
      shortfall: "0",
    })
    expect(summary.available).toBe(412_600_000_000_000_000_000n)
    expect(summary.reasons).toEqual(["buffer", "pendingDeposit", "other"])
    expect(summary.pendingCaps).toEqual({ perTxn: 2000n, perDay: 6000n, from: 1700001000 })
    expect(summary.pendingDeposits[0]!.availableAt).toBe(1700000500)
  })

  it("reads shortfall records as `repay` takes them", async () => {
    const { api: client } = api(() => ({
      json: {
        items: [
          {
            txnId: "t1",
            amount: "7",
            signedRecord: {
              record: {
                card: "0xabc",
                txn: "0xdef",
                authTime: "10",
                debited: "9",
                credited: "2",
                issuedAt: "11",
              },
              sig: "0a0b",
              keySlot: 1,
            },
          },
        ],
      },
    }))
    const [item] = await client.shortfalls("0xv")
    expect(item).toMatchObject({ txnId: "t1", amount: 7n })
    expect(item!.record).toMatchObject({ card: 0xabcn, txn: 0xdefn, debited: 9n, keySlot: 1 })
    expect(item!.record.sig).toEqual(new Uint8Array([10, 11]))
  })
})
