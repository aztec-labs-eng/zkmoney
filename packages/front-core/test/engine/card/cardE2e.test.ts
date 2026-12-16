// @vitest-environment node
// The wallet-driven end-to-end run (c6-record-1). It runs only inside zkmoney-card's `e2e/src/serve.ts`, which starts
// a local Aztec network, the card contracts, the provider simulator and the Card System, and sets CARD_E2E_ENV.
// The wallet's own card code drives the run: the session (card auth key from the account secret, passkey bind,
// signed Card API calls), the Vault seed derivation, and the co-signature checks. The serve helper submits the L2
// transactions, because the wallet's Oxide path needs an HTTP pool enclave that the local network does not run.
import { createHash, createSign, generateKeyPairSync } from "node:crypto"
import { readFileSync } from "node:fs"
import { createPace } from "@obsidion/core/cadence"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import { checkAddCardCosign, checkWithdrawCosign } from "../../../src/engine/card/cosignChecks"
import { openCardSession, type PasskeySigner } from "../../../src/engine/card/cardSession"
import { deriveVaultSeed } from "../../../src/engine/card/vaultKeys"
import { recoveryKeyArg, deriveRecoveryKey } from "../../../src/engine/card/recovery"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"

const envPath = process.env.CARD_E2E_ENV
const env = envPath
  ? (JSON.parse(readFileSync(envPath, "utf8")) as {
      cardApiUrl: string
      simUrl: string
      helperUrl: string
      account: string
      accountSecret: string
      origin: string
      rpId: string
    })
  : undefined

const post = async (url: string, body: unknown) => {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
  })
  const j = (await r.json()) as Record<string, unknown>
  if (!r.ok) throw new Error(`${url}: ${r.status} ${JSON.stringify(j)}`)
  return j
}

/** A WebAuthn passkey: signs authenticatorData || sha256(clientDataJSON) whose challenge is the bind digest. */
function passkey(origin: string, rpId: string): PasskeySigner {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const jwk = publicKey.export({ format: "jwk" })
  return {
    publicKey: async () => ({
      x: new Uint8Array(Buffer.from(jwk.x as string, "base64url")),
      y: new Uint8Array(Buffer.from(jwk.y as string, "base64url")),
    }),
    sign: async (challenge) => {
      const authenticatorData = Buffer.concat([
        createHash("sha256").update(rpId).digest(),
        Buffer.from([0x05]),
        Buffer.alloc(4),
      ])
      const clientDataJSON = Buffer.from(
        JSON.stringify({
          type: "webauthn.get",
          challenge: Buffer.from(challenge).toString("base64url"),
          origin,
        }),
      )
      const s = createSign("sha256")
      s.update(
        Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]),
      )
      return {
        authenticatorData: new Uint8Array(authenticatorData),
        clientDataJSON: new Uint8Array(clientDataJSON),
        signature: new Uint8Array(s.sign(privateKey)),
      }
    },
  }
}

describe.runIf(env !== undefined)("card flow driven by the wallet code (local network)", () => {
  it(
    "binds, applies, creates and funds a Vault, issues, adds and registers the card, pays a purchase, and withdraws",
    { timeout: 900_000 },
    async () => {
      if (!env) return
      const msk = Fr.fromString(env.accountSecret)
      const pk = passkey(env.origin, env.rpId)
      // A new device runs a new session with the same account secret and no stored state.
      const openSession = () =>
        openCardSession({
          apiUrl: env.cardApiUrl,
          fetch: ((url: string, init?: RequestInit) =>
            fetch(url, {
              ...init,
              headers: { ...(init?.headers as Record<string, string>), origin: env.origin },
            })) as typeof fetch,
          now: () => Date.now(),
          account: () => env.account,
          secretKey: async () => new Uint8Array(msk.toBuffer()),
          passkey: async () => pk,
          accountInstance: async () => {
            const { x, y } = await pk.publicKey()
            return {
              address: env.account,
              passkeyX: Buffer.from(x).toString("hex"),
              passkeyY: Buffer.from(y).toString("hex"),
            }
          },
          random: (n) => crypto.getRandomValues(new Uint8Array(n)),
          chain: { vaultAt: async () => undefined as never, exists: async () => false },
          query: queries({
            pace: createPace(),
            visible: memoryStore(true).readonly,
            now: () => Date.now(),
          }),
        })
      const session = openSession()
      const step = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
        try {
          const r = await fn()
          console.log(`PASS (wallet) ${name}`)
          return r
        } catch (e) {
          console.log(`FAIL (wallet) ${name}: ${(e as Error).message}`)
          throw e
        }
      }

      await step("start the session and bind the card auth key", async () => {
        await session.start()
        await session.bind()
        expect(session.auth.get()).toEqual({ status: "ready" })
      })
      const api = session.api()
      await step("read the program config", async () => {
        const c = await api.config()
        expect(c).toBeDefined()
      })
      await step("apply", () =>
        api.apply({
          kycToken: "dev-ok",
          phone: "+15550002",
          email: "w@example.org",
          signedAt: Math.floor(Date.now() / 1000),
        }),
      )
      const seed = await deriveVaultSeed(msk, 0)
      const { vault } = (await step(
        "create and fund the Vault (helper submits the wallet's request)",
        () =>
          post(`${env.helperUrl}/chain/create-fund`, {
            index: 0,
            amount: (100n * 10n ** 18n).toString(),
            perTxn: (500n * 10n ** 18n).toString(),
            perDay: (1000n * 10n ** 18n).toString(),
            recovery: JSON.stringify(
              recoveryKeyArg(deriveRecoveryKey(new Uint8Array(msk.toBuffer()))),
              (_k, v) => (typeof v === "bigint" ? v.toString() : v),
            ),
          }),
      )) as { vault: string }
      await step("announce the Vault and issue the card after the funding lands", async () => {
        await api.announceVault(vault, 0)
        for (let i = 0; i < 30; i++) {
          await post(`${env.helperUrl}/chain/tick`, {})
          try {
            await api.issue(vault)
            return
          } catch {
            await new Promise((r) => setTimeout(r, 1000))
          }
        }
        throw new Error("issue kept failing")
      })
      const card = (await api.cards())[0]!
      await step(
        "co-sign the card addition, check it in the wallet, and add the card",
        async () => {
          const co = await api.cosignAddCard(card.id, vault)
          checkAddCardCosign(
            { cardHash: co.cardHash, retire: 0n },
            co,
            Math.floor(Date.now() / 1000) - 3600,
          )
          await post(`${env.helperUrl}/chain/add-card`, {
            index: 0,
            cardHash: co.cardHash,
            retire: co.retire,
            nonce: co.nonce,
            expiry: co.expiry,
            keySlot: co.keySlot ?? 1,
            sig: Buffer.from(co.sig).toString("hex"),
          })
        },
      )
      await step("register the Vault with the wallet-derived secret and salt", () =>
        api.registerVault(vault, {
          vaultSecret: seed.secret.toString(),
          instance: { salt: seed.salt.toString() },
          keep: true,
        }),
      )
      await step("let the card become active and the deposit final", async () => {
        await post(`${env.helperUrl}/chain/warp`, { seconds: 200 })
        for (let i = 0; i < 90; i++) {
          await post(`${env.helperUrl}/chain/tick`, {})
          const s = await api.summary(vault)
          if (s.available > 0n) return
          await new Promise((r) => setTimeout(r, 1000))
        }
        throw new Error("the deposit never became available")
      })
      // The wallet never sees the provider's card ID. The test finds it in the simulator by the card hash, which is the
      // low 248 bits of sha256("sim:<provider card ID>").
      const simState = (await (await fetch(`${env.simUrl}/sim/state`)).json()) as {
        cards: { id: string }[]
      }
      const hashOf = (id: string) =>
        BigInt(`0x${createHash("sha256").update(`sim:${id}`).digest("hex").slice(2)}`)
      const providerCardId = simState.cards.find((c) => hashOf(c.id) === card.cardHash)!.id
      await step("a purchase is approved and settled; the wallet shows it", async () => {
        const p = await post(`${env.simUrl}/sim/purchase`, { cardId: providerCardId, amount: 2500 })
        expect(p.approved).toBe(true)
        await post(`${env.simUrl}/sim/clear`, { txnId: p.txnId })
        for (let i = 0; i < 120; i++) {
          await post(`${env.helperUrl}/chain/tick`, {})
          const b = await post(`${env.helperUrl}/chain/balance`, { index: 0 })
          if (BigInt(b.vault as string) === 75n * 10n ** 18n) break
          await new Promise((r) => setTimeout(r, 1000))
        }
        const b = await post(`${env.helperUrl}/chain/balance`, { index: 0 })
        expect(BigInt(b.vault as string)).toBe(75n * 10n ** 18n)
        const txns = await api.transactions(vault)
        expect(txns.length).toBeGreaterThan(0)
      })
      await step(
        "a second device with the same account secret uses the card with no new bind",
        async () => {
          const other = openSession()
          expect(await other.start()).toEqual({ status: "ready" })
          const s = await other.api().summary(vault)
          expect(s.final).toBeGreaterThan(0n)
        },
      )
      await step("a co-signed withdrawal of $10, checked by the wallet", async () => {
        // The co-signer refuses while a payment is in flight or a deposit is not final; both clear by themselves.
        let co: Awaited<ReturnType<typeof api.cosignWithdraw>> | undefined
        for (let i = 0; i < 120 && !co; i++) {
          try {
            co = await api.cosignWithdraw(vault, 1000n)
          } catch (e) {
            if (
              !/PAYMENT_IN_FLIGHT|NOT_WITHDRAWABLE/.test(
                String((e as Error).message) + JSON.stringify(e),
              )
            )
              throw e
            await post(`${env.helperUrl}/chain/tick`, {})
            await new Promise((r) => setTimeout(r, 1000))
          }
        }
        if (!co) throw new Error("the co-signer never signed")
        checkWithdrawCosign(co.amount, co, Math.floor(Date.now() / 1000) - 3600)
        await post(`${env.helperUrl}/chain/withdraw`, {
          index: 0,
          amount: co.amount,
          nonce: co.nonce,
          expiry: co.expiry,
          keySlot: co.keySlot ?? 1,
          sig: Buffer.from(co.sig).toString("hex"),
        })
        const b = await post(`${env.helperUrl}/chain/balance`, { index: 0 })
        expect(BigInt(b.vault as string)).toBe(65n * 10n ** 18n)
      })
    },
  )
})
