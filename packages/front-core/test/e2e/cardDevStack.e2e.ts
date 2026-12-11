// The Card client against the Card System's dev stack (its `packages/services/src/dev_main.ts`: User Gateway,
// fake L2 and Rain simulator, on a Postgres). Not part of `pnpm test`: it needs the stack running.
//
//   CARD_STACK_PORT=<port> pnpm exec vitest run -c vitest.e2e.config.ts test/e2e/cardDevStack.e2e.ts
//
// The stack serves the User Gateway on PORT, the fake L2 on PORT+1 and the simulator on PORT+2.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto"
import { describe, expect, it } from "vitest"
import { CardApi, type PasskeySigner } from "../../src/card/cardApi"
import { CardClient } from "../../src/card/cardClient"
import { FakeL2Chain } from "../../src/card/fakeL2Chain"

const port = Number(process.env.CARD_STACK_PORT ?? 0)
const run = port === 0 ? describe.skip : describe

const gateway = `http://127.0.0.1:${port}`
const l2 = `http://127.0.0.1:${port + 1}`
const sim = `http://127.0.0.1:${port + 2}`

async function post(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  return (await res.json()) as Record<string, unknown>
}

async function until<T>(what: string, step: () => Promise<T | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await step()
    if (v !== undefined) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 500))
  }
}

run("Card client on the dev stack", () => {
  it("applies, funds, buys, locks, withdraws and recovers", async () => {
    const chain = new FakeL2Chain(l2)
    // The account: a P-256 passkey, an L2 address and a master secret. A test key stands in for the ceremony.
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
    const oxideAccount = `0x${randomBytes(20).toString("hex")}`
    const l2Address = `0x${randomBytes(31).toString("hex")}`
    const msk = BigInt(`0x${randomBytes(31).toString("hex")}`)
    const passkey: PasskeySigner = {
      passkeyIndex: 0,
      signNonce: async (nonce) => sign("sha256", Buffer.from(nonce), privateKey).toString("hex"),
    }
    await chain.setAccount({ oxideAccount, l2Address, passkeys: [publicKey.export({ format: "jwk" })] })

    // The backend does not yet put `provider_card_id` in `GET /card`, so the test reads it from the simulator.
    const cardIds = async () =>
      ((await (await fetch(`${sim}/sim/state`)).json()) as { cards: { id: string }[] }).cards.map((c) => c.id)
    const fetchWithCardId = (async (url: string, init?: RequestInit) => {
      const res = await fetch(url, init)
      if (!url.endsWith("/card") || init?.method !== "GET") return res
      const body = (await res.json()) as { cards: Record<string, unknown>[] }
      const ids = await cardIds()
      body.cards.forEach((c, i) => (c.provider_card_id = c.status === "cancelled" ? null : (ids[i] ?? null)))
      return new Response(JSON.stringify(body), { status: res.status })
    }) as typeof fetch

    const makeClient = () =>
      new CardClient({
        api: new CardApi(gateway, fetchWithCardId),
        chain,
        msk,
        oxideAccount,
        passkey,
        provider: "rain",
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      })
    const client = makeClient()

    // Sign in and apply. The simulator approves, and the card arrives on the next tick.
    await client.signIn()
    expect((await client.status()).application).toBeNull()
    await client.apply({
      encryptedPayload: "ciphertext",
      kycResult: { personKey: randomBytes(8).toString("hex") },
      disclosuresAcceptedAt: new Date().toISOString(),
      accountSignature: "0x01",
    })
    const card = await client.waitForCard({ everyMs: 500 })
    expect(card.providerCardId).toBeTruthy()
    const providerCardId = card.providerCardId as string

    // Vault: deploy, add the card, register.
    const vault = await client.registerVault()
    expect((await client.discoverVaults()).map((v) => v.view.address)).toEqual([vault.view.address])

    // Fund: the deposit counts once its block is final and the Vault Manager has synced.
    await client.fund(50_000n)
    await chain.finalize()
    const funded = await until("funds", async () => {
      const s = await client.card()
      return s.state.vault?.tokensFinal === 50_000n ? s : undefined
    })
    expect(funded.available).toBe(50_000n)

    // Buy through the simulator, settle, and let the Signer record reach the Vault.
    const auth = await post(`${sim}/sim/authorize`, { cardId: providerCardId, amount: 1_500 })
    expect(auth.approved).toBe(true)
    await post(`${sim}/sim/settle`, { txnId: auth.txnId })
    const bought = await until("the debit", async () => {
      await chain.mine()
      await chain.finalize()
      const s = await client.card()
      return s.vault !== undefined && s.vault.tokensFinal < 50_000n ? s : undefined
    })
    expect(bought.vault?.tokensFinal).toBe(48_500n)
    expect(bought.state.txns.some((t) => t.debited === 1_500n)).toBe(true)

    // Card details: the Card System returns ciphertext only. The simulator's is a placeholder, so we stop there.
    await expect(client.details()).rejects.toThrow()

    // Lock: the Card System declines at once. Unlock lets a purchase through again.
    await client.lock()
    expect((await post(`${sim}/sim/authorize`, { cardId: providerCardId, amount: 500 })).approved).toBe(false)
    await client.unlock()
    const again = await post(`${sim}/sim/authorize`, { cardId: providerCardId, amount: 500 })
    expect(again.approved).toBe(true)

    // Fast withdraw: the co-signature, then `withdraw_fast`.
    await client.withdrawFast(10_000n, l2Address)
    await chain.finalize()
    const after = await until("the withdrawal", async () => {
      const s = await client.card()
      return s.vault !== undefined && s.vault.tokensFinal <= 38_500n ? s : undefined
    })
    expect(after.vault?.tokensFinal).toBe(38_500n)

    // A new device has only the master secret and a passkey of the account.
    const fresh = makeClient()
    await fresh.signIn()
    const recovered = await fresh.recover()
    expect(recovered.vaults.map((v) => v.view.address)).toEqual([vault.view.address])
    expect(recovered.recovered).toEqual([])
    expect((await fresh.card()).vault?.tokensFinal).toBe(38_500n)
  })
})
