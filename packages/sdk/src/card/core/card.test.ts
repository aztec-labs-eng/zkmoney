import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { poseidon2Hash as zkpassportPoseidon2 } from "@zkpassport/poseidon2"
import { describe, expect, it } from "vitest"
import { createCardApi } from "./api.js"
import { authText, cardAuthHeader, cardAuthKeyPair } from "./auth.js"
import {
  OWNER_DOMAIN,
  accountIdOf,
  cardAuthKeyOf,
  cardCommitmentOf,
  publicKeyOf,
  vaultSecretsOf,
  withdrawMessageOf,
} from "./keys.js"
import { centsToBaseUnits, centsToDollars, dollarsToCents } from "./money.js"
import { summaryOf, transactionRows } from "./summary.js"
import { sha256Hex } from "./sha256.js"
import { CardApiError } from "./types.js"

// Fixed vectors. Each value comes from running `packages/vault-client/src/keys.ts` of the zkmoney-card repo
// (c5-signerless-1, commit 3dfab00) with node.
const MSK = new Fr(0x1234567890abcdefn)
const f = (h: string) => Fr.fromString(h)

describe("card keys match the zkmoney-card vault-client", () => {
  it("derives the secrets of Vault 0 and Vault 1", async () => {
    const v0 = await vaultSecretsOf(MSK, 0)
    expect(v0.secretKey).toEqual(
      f("0x0991e7dd2e7518234d89c702d9aa31cd77e5c44bbd0fd592779328de9632a0df"),
    )
    expect(v0.salt).toEqual(f("0x28e1965588c0ca6967b08e7405952f88c8bf5bd12001b3db8db4d2c99bc1aecf"))
    expect(v0.ownerSecret).toEqual(
      f("0x2b7bec7d5f49edb8feab90d616130cbc9d70f80fe40db801bec31ce2944e13d1"),
    )
    expect(v0.ownerHash).toEqual(
      f("0x1e8c074fda8a72f774ba23eecd356c488f904da1d84ae875b46836f6bf66759e"),
    )
    const v1 = await vaultSecretsOf(MSK, 1)
    expect(v1.secretKey).toEqual(
      f("0x0e45e18a4bb1e22275e274424b5c169020774c098265b90992a6f17e5a8df26d"),
    )
    expect(v1.ownerHash).toEqual(
      f("0x19dd37be8a6cc6770b67c01864d00f79127e9101d76f72f68157992232da61ae"),
    )
  })

  it("derives the card auth key, its public key and the account ID", async () => {
    const key = await cardAuthKeyOf(MSK, new Fr(0))
    expect(key.toString()).toBe(
      "0x1e6f05fa21905c7bc711fd9dc21c038ab0042369a891ecae41fb479098c4680b",
    )
    const pub = await publicKeyOf(key)
    expect(pub.x).toEqual(f("0x02409246e96a322d11f7e1e24922d0be7d642ba49798aea2799995243b2fc757"))
    expect(pub.y).toEqual(f("0x0685b834ce0ea72f86bddf44033faf48f0845cbf3c74dd6d3f4c1e4ffeb080d9"))
    expect(await accountIdOf(pub)).toEqual(
      f("0x1ec1afd2a8157f734cbefc7464f76d7cc8d5cf8bafa900a87345875813a4d02d"),
    )
  })

  it("hashes the withdrawal message and the card commitment", async () => {
    const vault = new AztecAddress(new Fr(0xaaan))
    const to = new AztecAddress(new Fr(0xbbbn))
    expect(
      await withdrawMessageOf({ vault, amount: 5000n, to, nonce: new Fr(7), expiry: 1700000000n }),
    ).toEqual(f("0x18d04277796aa806aa45a35eca663c2750a4b1dfef5878e4bd6b0ac12771c856"))
    const accountKeyHash = f("0x1ec1afd2a8157f734cbefc7464f76d7cc8d5cf8bafa900a87345875813a4d02d")
    expect(
      await cardCommitmentOf({
        provider: "rain",
        cardId: "card_123",
        accountKeyHash,
        salt: new Fr(9),
      }),
    ).toEqual(f("0x262f2dc08012e23f637a4e4e4978011920875413d2baf7b2b41d0f6bc7072f59"))
  })

  it("agrees with an independent Poseidon2 implementation on the owner hash", async () => {
    const owner = f("0x2b7bec7d5f49edb8feab90d616130cbc9d70f80fe40db801bec31ce2944e13d1")
    const ours = await poseidon2Hash([OWNER_DOMAIN, owner])
    const theirs = zkpassportPoseidon2([OWNER_DOMAIN.toBigInt(), owner.toBigInt()])
    expect(ours.toBigInt()).toBe(theirs)
    expect(ours).toEqual(f("0x1e8c074fda8a72f774ba23eecd356c488f904da1d84ae875b46836f6bf66759e"))
  })
})

describe("CardAuth header", () => {
  it("signs the method, path, time and body hash, and the signature verifies", async () => {
    const key = await cardAuthKeyOf(MSK, new Fr(0))
    const auth = await cardAuthKeyPair(key)
    const body = JSON.stringify({ a: 1 })
    const header = await cardAuthHeader(
      auth,
      { method: "POST", path: "/v1/cards", body },
      1700000000,
    )
    const [scheme, token] = header.split(" ")
    expect(scheme).toBe("CardAuth")
    const [x, y, ts, sig] = token!.split(".")
    expect(ts).toBe("1700000000")
    expect(Fr.fromString(x!)).toEqual(auth.publicKey.x)
    expect(Fr.fromString(y!)).toEqual(auth.publicKey.y)
    expect(sig).toHaveLength(128)
    const text = authText("POST", "/v1/cards", 1700000000, await sha256Hex(body))
    const { poseidon2HashBytes } = await import("@aztec-labs/foundation/crypto/poseidon")
    const digest = await poseidon2HashBytes(Buffer.from(text, "utf8"))
    const { SchnorrSignature } = await import("@aztec-labs/foundation/crypto/schnorr")
    const parsed = new SchnorrSignature(Buffer.from(sig!, "hex"))
    const point = await new Schnorr().computePublicKey(key)
    expect(await new Schnorr().verifySignature(digest, point, parsed)).toBe(true)
  })

  it("hashes the empty body with SHA-256", async () => {
    expect(await sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    )
  })
})

describe("Card API client", () => {
  const key = cardAuthKeyOf(MSK, new Fr(0)).then(cardAuthKeyPair)
  const urls = { card: "http://c/", ledger: "http://l", settler: "http://s", sim: "http://m" }

  it("sends signed requests and parses answers", async () => {
    const seen: { url: string; init: RequestInit }[] = []
    const api = createCardApi({
      urls,
      auth: () => key,
      now: () => 1700000000,
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, init })
        return new Response(JSON.stringify({ eligible: true }), { status: 200 })
      }) as never,
    })
    expect(await api.eligibility("GB")).toEqual({ eligible: true })
    expect(seen[0]!.url).toBe("http://c/v1/eligibility?country=GB")
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toMatch(/^CardAuth /)
  })

  it("turns a 404 on the application into undefined and other refusals into CardApiError", async () => {
    let status = 404
    const api = createCardApi({
      urls,
      auth: () => key,
      fetch: (async () =>
        new Response(JSON.stringify({ error: status === 404 ? "none" : "exceeds_withdrawable" }), {
          status,
        })) as never,
    })
    expect(await api.application()).toBeUndefined()
    status = 409
    await expect(api.withdrawal("0x1", "100", "0x2")).rejects.toMatchObject({
      status: 409,
      code: "exceeds_withdrawable",
    })
    await expect(api.withdrawal("0x1", "100", "0x2")).rejects.toBeInstanceOf(CardApiError)
  })

  it("sends simulator calls with no CardAuth header", async () => {
    const seen: RequestInit[] = []
    const api = createCardApi({
      urls,
      auth: () => key,
      fetch: (async (_url: string, init: RequestInit) => {
        seen.push(init)
        return new Response(JSON.stringify({ txnId: "t1", approved: true }), { status: 200 })
      }) as never,
    })
    expect(await api.sim.authorize({ cardId: "c", amount: "100" })).toMatchObject({
      approved: true,
    })
    expect((seen[0]!.headers as Record<string, string>).authorization).toBeUndefined()
  })
})

describe("summary mapping", () => {
  it("maps cents, holds, pending deposits and pending caps", () => {
    const summary = summaryOf({
      balance: "10000",
      credit: "500",
      reserved: "1200",
      owed: "300",
      withdrawPending: "0",
      shortfall: "0",
      spendable: "8000",
      withdrawable: "7500",
      pendingDeposits: [{ amount: "2500", availableAt: 1700000600 }],
      holds: [{ reason: "open_purchase", amount: "1200" }],
      caps: {
        perTx: "50000",
        perDay: "100000",
        pending: { perTx: "20000", perDay: "40000", appliesAt: "1700086400" },
      },
      exit: { amount: "4000", payoutAt: 1700090000 },
    })
    expect(summary.availableFunds).toBe(7500n)
    expect(summary.totalSpendable).toBe(8000n)
    expect(summary.pendingPurchases).toBe(1500n)
    expect(summary.pendingDeposits).toEqual([{ amount: 2500n, availableAt: 1700000600 }])
    expect(summary.caps.pending).toEqual({ perTx: 20000n, perDay: 40000n, appliesAt: 1700086400 })
    expect(summary.exit).toEqual({ amount: 4000n, payoutAt: 1700090000 })
  })

  it("orders transactions newest first and keeps decline reasons", () => {
    const rows = transactionRows([
      {
        txnId: "a",
        cardId: "c",
        status: "settled",
        amount: "100",
        merchant: { name: "A", category: "x" },
        authorizedAt: 10,
      },
      {
        txnId: "b",
        cardId: "c",
        status: "declined",
        amount: "200",
        merchant: { name: "B", category: "y" },
        authorizedAt: 20,
        declineReason: "cap_per_tx",
      },
    ])
    expect(rows.map((row) => row.id)).toEqual(["b", "a"])
    expect(rows[0]!.declineReason).toBe("cap_per_tx")
  })
})

describe("money", () => {
  it("converts cents and dollars with no float", () => {
    expect(dollarsToCents("12.5")).toBe(1250n)
    expect(dollarsToCents("7")).toBe(700n)
    expect(() => dollarsToCents("1.234")).toThrow()
    expect(centsToDollars(1250n)).toBe("12.50")
    expect(centsToBaseUnits(1n)).toBe(10n ** 16n)
  })
})
