// @vitest-environment node
import { describe, expect, it } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { CardApi } from "../../src/card/cardApi"
import { CardClient } from "../../src/card/cardClient"
import { cardHashOf, fakeVaultAddress } from "../../src/card/cardKeys"
import type { VaultChain, VaultView } from "../../src/card/vaultChain"

const passkey = { passkeyIndex: 0, signNonce: async (n: string) => `sig:${n}` }

/** The Vaults of an in-memory chain. */
function memoryChain() {
  const vaults = new Map<string, VaultView>()
  const log: string[] = []
  const chain: VaultChain = {
    addressOf: async (k) => fakeVaultAddress(k.secret),
    deploy: async (v) => {
      const address = fakeVaultAddress(v.secret)
      vaults.set(v.secret, {
        address,
        controller: v.controller,
        policy: { ...v.policy, locked: false, effectiveFrom: 0n },
        cards: [],
        retired: [],
        credit: 0n,
        shortfall: 0n,
        tokensLatest: 0n,
        tokensFinal: 0n,
        withdrawals: [],
        l2Time: 0n,
      })
      return { address }
    },
    read: async (k) => vaults.get(k.secret),
    deposit: async (a, n) => {
      for (const v of vaults.values()) if (v.address === a) v.tokensFinal += n
    },
    setPolicy: async (a, p) => {
      log.push(`policy locked=${p.locked} cap=${p.perTxnCap}`)
      for (const v of vaults.values()) if (v.address === a) v.policy = { ...p, effectiveFrom: 0n }
    },
    addCard: async (a, h, retire) => {
      log.push(`addCard retire=${retire !== 0n}`)
      for (const v of vaults.values()) if (v.address === a) v.cards.push(h)
    },
    withdrawFast: async (a, w) => {
      log.push(`withdrawFast ${w.amount} ${w.cosignature.nonce}`)
    },
    requestWithdrawal: async (_a, n) => void log.push(`request ${n}`),
    repayShortfall: async () => undefined,
    setController: async () => undefined,
    recoverControl: async (_a, r) => void log.push(`recover ${r.newController}`),
  }
  return { chain, vaults, log }
}

/** A Card System that answers the routes the client calls. */
function gateway() {
  const calls: string[] = []
  let providerCardId = "card_1"
  const card = () => ({
    cards: [
      { id: providerCardId === "card_1" ? "1" : "2", status: "active", user_locked: false, system_locked: false, provider_card_id: providerCardId },
    ],
    vault: null,
    txns: [],
    pending: [],
  })
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname
    calls.push(`${init?.method} ${path}`)
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    const reply = (o: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(o) })
    if (path === "/session/challenge") return reply({ nonce: "ab" })
    if (path === "/session") {
      if (body.signature !== "sig:ab") return { ok: false, status: 401, text: async () => JSON.stringify({ error: "bad signature" }) }
      return reply({ token: "t", l2Address: "0x1234" })
    }
    if (path === "/card") return reply(card())
    if (path === "/card/replace") {
      providerCardId = "card_2"
      return reply({ queued: "cancel" })
    }
    if (path === "/withdraw/cosign")
      return reply({
        nonce: "9",
        expiresAt: "99",
        signature: { s: { type: "Buffer", data: [1, 2] }, e: "0304" },
        cosigner: { x: "1", y: "2" },
      })
    return reply({})
  }) as unknown as typeof fetch
  return { fetchFn, calls }
}

function setup() {
  const g = gateway()
  const c = memoryChain()
  const client = new CardClient({
    api: new CardApi("http://gw", g.fetchFn),
    chain: c.chain,
    msk: 42n,
    oxideAccount: "0xabc",
    passkey,
    provider: "rain",
    sleep: async () => undefined,
  })
  return { client, ...g, ...c }
}

describe("CardClient", () => {
  it("registers one Vault for the card and reuses it on a second run", async () => {
    const { client, vaults, calls } = setup()
    await client.signIn()
    await client.registerVault()
    await client.registerVault()
    expect(vaults.size).toBe(1)
    expect([...vaults.values()][0].cards).toEqual([await cardHashOf("rain", "card_1")])
    expect(calls.filter((c) => c === "POST /vault/register")).toHaveLength(2)
  })

  it("locks at the Card System and on the Vault, and keeps the caps", async () => {
    const { client, log, calls } = setup()
    await client.signIn()
    await client.registerVault({ caps: { perTxnCap: 5n, perDayCap: 9n } })
    await client.lock()
    expect(calls).toContain("POST /card/lock")
    expect(log).toContain("policy locked=true cap=5")
  })

  it("replaces the card: the new card goes in the Vault and retires the old one", async () => {
    const { client, vaults, log } = setup()
    await client.signIn()
    await client.registerVault()
    const fresh = await client.replace()
    expect(fresh.providerCardId).toBe("card_2")
    expect(log).toContain("addCard retire=true")
    expect([...vaults.values()][0].cards).toContain(await cardHashOf("rain", "card_2"))
  })

  it("reads the co-signature, including a Buffer that went through JSON", async () => {
    const { client, log } = setup()
    await client.signIn()
    await client.registerVault()
    await client.withdrawFast(100n, "0x99")
    expect(log).toContain("withdrawFast 100 9")
  })

  it("finds the Vaults on a new device from the MSK alone and recovers control of each", async () => {
    const first = setup()
    await first.client.signIn()
    await first.client.registerVault()
    // The account's address changed: a new device signs in under another L2 address.
    for (const v of first.vaults.values()) v.controller = "0x9999"
    const { vaults, recovered } = await first.client.recover()
    expect(vaults).toHaveLength(1)
    expect(recovered).toEqual([[...first.vaults.values()][0].address])
    expect(first.log).toContain("recover 0x1234")
  })

  it("refuses a flow before sign-in", async () => {
    const { client } = setup()
    await expect(client.registerVault()).rejects.toMatchObject({ code: "card.notReady" })
    await expect(client.fund(1n)).rejects.toBeInstanceOf(WalletError)
  })

  it("maps a refused sign-in to its code", async () => {
    const g = gateway()
    const api = new CardApi("http://gw", g.fetchFn)
    await expect(api.signIn("0xabc", { passkeyIndex: 0, signNonce: async () => "bad" })).rejects.toMatchObject({
      code: "card.signInFailed",
    })
  })
})
