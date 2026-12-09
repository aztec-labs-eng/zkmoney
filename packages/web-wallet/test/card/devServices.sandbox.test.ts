/**
 * The card ports of a `VITE_CARD_MODE=dev-services` build against the real card services of the
 * card repo: the User-Provider Proxy with the dev stand-in of the KYC verifier, and the provider
 * simulator behind HTTP Basic, on the false Rain server and the fake L2. The adapter applies,
 * opens a session of the account's card auth key, reads the issued card, locks it, registers a
 * vault with sealed keys, and the Sandbox tools' control client asks for a purchase.
 *
 * Run: DEV_SERVICES_JSON=<file> SIM_BASIC=<user:password> pnpm test:sandbox test/card/devServices.sandbox.test.ts
 * The JSON names `api` (the proxy), `sim` (the simulator) and `hook` (a route of the test stack
 * that gives the fake L2 a CardNote, as the wallet's `add_card` does on the Aztec L2).
 */
import {
  constants,
  createCipheriv,
  generateKeyPairSync,
  publicEncrypt,
  randomBytes,
} from "node:crypto"
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { DEPLOYED_SANDBOX_KYC_PROOF, httpCardholderService } from "@obsidion/front-core"
import { cardControl } from "../../src/app/cardControl"

const file = process.env.DEV_SERVICES_JSON
const basic = process.env.SIM_BASIC
const stack = file
  ? (JSON.parse(readFileSync(file, "utf8")) as { api: string; sim: string; hook: string })
  : undefined

/**
 * An envelope of the form of `sealVaultKeys` of `@zkmoney-card/wallet` (the card repo tests that one
 * against its key store). The fake L2 of the test stack never opens it.
 */
function sealed(vault: string) {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const dataKey = randomBytes(32)
  const nonce = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", dataKey, nonce).setAAD(Buffer.from(vault))
  const body = Buffer.concat([cipher.update("{}"), cipher.final(), cipher.getAuthTag()])
  const wrapped = publicEncrypt(
    { key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    dataKey,
  )
  return {
    kmsKeyId: "local:test",
    wrappedDataKey: wrapped.toString("base64"),
    nonce: nonce.toString("base64"),
    ciphertext: body.toString("base64"),
  }
}

describe.skipIf(!stack || !basic)("the dev-services card ports on the real services", () => {
  const { api, sim, hook } = stack ?? { api: "", sim: "", hook: "" }
  const caller = `0x${randomBytes(32).toString("hex")}`
  const seed = randomBytes(32)
  const service = httpCardholderService(
    { cardholderApiUrl: api, waitlistUrl: api, auth: "session" },
    { fetch, caller: () => caller, cardAuthSeed: async () => seed },
  )
  const control = cardControl({ controlUrl: sim, controlBasic: true })
  let cardId = ""

  it("asks the person for the simulator's credentials, and keeps them in memory", async () => {
    expect(control.needsCredentials()).toBe(true)
    await expect(control.post("/sandbox/decide", {})).rejects.toMatchObject({
      code: "card.vaultsUnavailable",
    })
    control.setCredentials("wrong", "wrong")
    await expect(control.post("/sandbox/decide", {})).rejects.toThrow(/401/)
    // A refused pair is forgotten, so the tools ask again.
    expect(control.needsCredentials()).toBe(true)
    const [user, ...password] = (basic as string).split(":")
    control.setCredentials(user, password.join(":"))
    expect(control.needsCredentials()).toBe(false)
  })

  it("applies with the fixed proof and reads the card through a session of the card auth key", async () => {
    expect(await service.isEligible("MX")).toBe(true)
    expect(await service.applicationStatus()).toBe("none")
    expect(await service.listCards()).toEqual([])
    await service.apply({
      proof: DEPLOYED_SANDBOX_KYC_PROOF,
      address: { country: "MX", town: "Ciudad de México", formattedAddress: "Calle Falsa 123" },
      email: "ana@example.com",
      phoneNumber: `+5215${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
    })
    // The simulator only confirms Rain's decision.
    expect(
      await control.post("/sandbox/decide", { cardholderId: caller, approved: true }),
    ).toEqual({ status: "approved" })
    expect(await service.applicationStatus()).toBe("approved")
    const card = await service.issueCard()
    expect(card).toMatchObject({ status: "active", locked: false })
    cardId = card.cardId
    expect(cardId).toMatch(/^rain:/)
    expect((await service.listCards()).map((c) => c.cardId)).toEqual([cardId])
    expect((await service.lock(cardId)).locked).toBe(true)
    expect((await service.unlock(cardId)).locked).toBe(false)
  })

  it("refuses a vault with no card on the L2, then links it with sealed keys, and once more without", async () => {
    const vault = `0x${randomBytes(32).toString("hex")}`
    const keys = sealed(vault)
    await expect(service.registerVault({ vault, cardId, sealed: keys })).rejects.toMatchObject({
      code: "card.vaultsUnavailable",
    })
    await fetch(hook, { method: "POST", body: JSON.stringify({ vault, cardId }) })
    await service.registerVault({ vault, cardId, sealed: keys })
    // A retry after a lost answer: the services keep the first keys, and the adapter links without.
    await service.registerVault({ vault, cardId, sealed: keys })
  })

  it("asks the simulator for a purchase on the card, as the Sandbox tools do", async () => {
    const answer = await control.post("/sandbox/simulate/authorize", { cardId, cents: 1250 })
    // The fake L2 has no funds in the vault, so the Authorizer may decline; either way Rain
    // answered and the services decided.
    expect(["authorized", "declined"]).toContain(answer.outcome)
    expect((await service.listTransactions(cardId, { limit: 10 })).rows).toBeInstanceOf(Array)
  })
})
