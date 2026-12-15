import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import { createCardApi } from "./api.js"
import { authText, cardAuthHeader } from "./auth.js"
import { cardAuthPublicKeyOf, cardAuthSecretOf, cardHashOf, vaultSecretsOf } from "./keys.js"
import { centsToBaseUnits, centsToDollars, dollarsToCents } from "./money.js"
import { sha256Hex } from "./sha256.js"
import { applicationOf, cardRecordsOf, summaryOf, transactionRows } from "./summary.js"
import { CardApiError, type CardOverview, type OverviewVault } from "./types.js"

// Fixed vectors. Each value comes from running `packages/chain/src/keys.ts`, `cardHashOf` and
// `cardAuthHeader` of `user_api.ts` in the zkmoney-card repo (branch c5-coord) with node.
const MSK = new Fr(0x1234567890abcdefn)
const f = (h: string) => Fr.fromString(h)

describe("card keys match the zkmoney-card chain package", () => {
  it("derives the secrets of Vault 0 and Vault 1", async () => {
    const v0 = await vaultSecretsOf(MSK, 0)
    expect(v0.secretKey).toEqual(
      f("0x04217c4740002283eef9aed962533e2c551ef698aed7f90df8b7cc159a238395"),
    )
    expect(v0.salt).toEqual(f("0x25a5a2f492ef5596d2d03802526be0ec7bbe87dd4228a007946cec7dbcb2bf38"))
    expect(v0.ownerSecret).toEqual(
      f("0x05d1688d72cdb83c3d2204a5819f87b66ceb3186c65927ff5c1cfef13154190e"),
    )
    expect(v0.ownerHash).toEqual(
      f("0x21ebc21e27d924410975b2d69a2bd9472c123e2a8474eb3196df4e17386e2c2f"),
    )
    expect(v0.pocketSecretKey).toEqual(
      f("0x25cc4be99c14ad0d84a94eddc74666dee8c343719084291c3bc64ea297b41332"),
    )
    expect(v0.pocketSalt).toEqual(
      f("0x28770937e50e4620650e4c905344567996edc83585ccd980c99b28b6488e18b8"),
    )
    const v1 = await vaultSecretsOf(MSK, 1)
    expect(v1.secretKey).toEqual(
      f("0x117fb9b09ffe9574ddd035cdffa09a2e3b9ad85d4c79c233687cc6b5f350f233"),
    )
    expect(v1.ownerHash).toEqual(
      f("0x0081b0550dd89642cbb737f9124374731da4a8857140041e74c3341ebdc8db9a"),
    )
  })

  it("derives the card auth secret and the card hash", async () => {
    expect(Buffer.from(await cardAuthSecretOf(MSK)).toString("hex")).toBe(
      "824d606e1df14808d616ac427473b2b4f1b37cec881013402a9edc305bc04b0e",
    )
    expect(await cardHashOf("card_123")).toEqual(
      f("0x04b3a4dd3735b7e68e26431013c374b1f4d1af51d03cce2589b1fc42c39da275"),
    )
  })
})

describe("X-Card-Auth header", () => {
  it("matches the header that the zkmoney-card cardAuthHeader makes", async () => {
    const secret = await cardAuthSecretOf(MSK)
    expect(cardAuthPublicKeyOf(secret)).toBe(
      "33fbbb6e74ba2c85f99cfa9003b2f99523a84fc9e3becd3b3dca9dd8f1d41b19",
    )
    expect(
      await cardAuthHeader(
        secret,
        { method: "POST", path: "/v1/cards/issue", body: JSON.stringify({ a: 1 }) },
        1700000000,
      ),
    ).toBe(
      "33fbbb6e74ba2c85f99cfa9003b2f99523a84fc9e3becd3b3dca9dd8f1d41b19.1700000000.2c98486b86ea461219cfd47436de36cbc595f15466ad9ca2985e737df9500e328abc31f02392f9ec160f5e81e60fd528a09b3cc59c78767ad162c84081cd7a03",
    )
  })

  it("covers the method, path, time and body hash", () => {
    expect(authText("GET", "/v1/overview", 5, "ab")).toBe("GET /v1/overview 5 ab")
  })

  it("hashes the empty body with SHA-256", async () => {
    expect(await sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    )
  })
})

describe("Card API client", () => {
  const urls = { card: "http://c/", sim: "http://m" }
  const auth = async () => cardAuthSecretOf(MSK)

  it("sends signed requests to the user API and reads the co-signer URL from the config", async () => {
    const seen: { url: string; init: RequestInit }[] = []
    const api = createCardApi({
      urls,
      auth,
      now: () => 1700000000,
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, init })
        const body = url.endsWith("/v1/config")
          ? { token: "0x1", batcher: "0x2", registry: "0x3", cosigner: "http://cos/" }
          : { vault: "0x1" }
        return new Response(JSON.stringify(body), { status: 200 })
      }) as never,
    })
    await api.config()
    expect((seen[0]!.init.headers as Record<string, string>)["x-card-auth"]).toBeUndefined()
    await api.overview()
    expect(seen[1]!.url).toBe("http://c/v1/overview")
    expect((seen[1]!.init.headers as Record<string, string>)["x-card-auth"]).toMatch(
      /^[0-9a-f]{64}\.1700000000\.[0-9a-f]{128}$/,
    )
    await api.cosign("500", "0x9")
    expect(seen[2]!.url).toBe("http://cos/v1/withdrawals/cosign")
    expect(seen[2]!.init.body).toBe(JSON.stringify({ amount: "500", to: "0x9" }))
  })

  it("turns a refusal into CardApiError", async () => {
    const api = createCardApi({
      urls,
      auth,
      fetch: (async () =>
        new Response(JSON.stringify({ error: "no_session" }), { status: 401 })) as never,
    })
    await expect(api.overview()).rejects.toBeInstanceOf(CardApiError)
    await expect(api.overview()).rejects.toMatchObject({ status: 401, code: "no_session" })
  })

  it("sends control calls to the fake provider with no auth header", async () => {
    const seen: RequestInit[] = []
    const urlsSeen: string[] = []
    const api = createCardApi({
      urls,
      auth,
      fetch: (async (url: string, init: RequestInit) => {
        urlsSeen.push(url)
        seen.push(init)
        return new Response(JSON.stringify({ decision: "approved", txnId: "t1" }), { status: 200 })
      }) as never,
    })
    expect(await api.sim.authorize({ cardId: "c", amount: "100" })).toMatchObject({
      decision: "approved",
    })
    expect(urlsSeen[0]).toBe("http://m/sandbox/authorize")
    expect((seen[0]!.headers as Record<string, string>)["x-card-auth"]).toBeUndefined()
  })
})

const vault: OverviewVault = {
  address: "0xabc",
  verified: true,
  spendable: "8000",
  withdrawable: "7500",
  depositsPending: "2500",
  cardCredit: "500",
  pendingPurchases: "1200",
  owed: "300",
  shortfall: "0",
  caps: { perTxn: "20000", perDay: "40000", appliesAt: "1700086400", oldPerTxn: "50000", oldPerDay: "100000" },
  exit: { amount: "4000", recordedAt: "1700000000" },
}

describe("overview mapping", () => {
  it("maps cents, holds, deposits, pending caps and the exit", () => {
    const summary = summaryOf(vault, 1700000000)
    expect(summary.availableFunds).toBe(7500n)
    expect(summary.totalSpendable).toBe(8000n)
    expect(summary.pendingPurchases).toBe(1500n)
    expect(summary.balance).toBe(9200n)
    expect(summary.holds).toEqual([{ reason: "open_purchase", amount: 1200n }])
    expect(summary.pendingDeposits).toEqual([{ amount: 2500n, availableAt: 0 }])
    expect(summary.caps).toEqual({
      perTx: 50000n,
      perDay: 100000n,
      pending: { perTx: 20000n, perDay: 40000n, appliesAt: 1700086400 },
    })
    expect(summary.exit).toEqual({ amount: 4000n, payoutAt: 1700000000 + 25 * 3600 })
  })

  it("shows the new caps once they apply, and no exit when none is open", () => {
    const summary = summaryOf({ ...vault, exit: { amount: "0", recordedAt: "0" } }, 1700086400)
    expect(summary.caps).toEqual({ perTx: 20000n, perDay: 40000n })
    expect(summary.exit).toBeUndefined()
  })

  it("reads the application status and the card rows", () => {
    expect(applicationOf(null)).toBeUndefined()
    expect(applicationOf("received")).toEqual({ status: "pending" })
    expect(applicationOf("approved")).toEqual({ status: "approved" })
    const overview: CardOverview = {
      application: "approved",
      vault,
      cards: [
        { provider_card_id: "card-a-1111", status: "closed", user_locked: false, system_locked: false, provider_locked: false, vault_id: "1", pending_vault_id: null },
        { provider_card_id: "card-b-2222", status: "active", user_locked: true, system_locked: false, provider_locked: false, vault_id: null, pending_vault_id: "1" },
      ],
    }
    const cards = cardRecordsOf(overview)
    expect(cards[0]).toMatchObject({ replacedBy: "card-b-2222", vault: "0xabc" })
    expect(cards[1]).toMatchObject({ replacedBy: null, vault: null, vaultPending: true, userLocked: true, last4: "2222" })
  })

  it("orders purchases and declines newest first and keeps decline reasons", () => {
    const rows = transactionRows(
      {
        application: "approved",
        cards: [],
        vault,
        transactions: [
          { provider_txn_id: "a", authorized_at: "10", merchant: "A", mcc: "5411", approved: "100", margin: "0", released: "0", captured: "100", credited: "0", final: true, status: "completed" },
          { provider_txn_id: "p", authorized_at: "15", merchant: "P", mcc: null, approved: "50", margin: "0", released: "0", captured: "0", credited: "0", final: false, status: "pending" },
        ],
        declines: [{ reason: "cap_per_transaction", amount: "200", decided_at: "20", text: "Over the limit." }],
      },
      "c",
    )
    expect(rows.map((row) => [row.status, row.amount])).toEqual([
      ["declined", 200n],
      ["pending", 50n],
      ["settled", 100n],
    ])
    expect(rows[0]!.declineReason).toBe("cap_per_transaction")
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
