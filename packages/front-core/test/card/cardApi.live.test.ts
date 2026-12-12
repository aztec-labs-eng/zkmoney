// @vitest-environment node
/**
 * Drives the wallet's card code against a live Card System card-api (no chain). It checks that the wallet and the
 * Card System agree on the Vault address from the account secret, the registration body, the request signature,
 * the routes and their answers. Skipped unless CARD_LIVE_API_URL is set; CARD_LIVE_PROGRAM gives the program values
 * as JSON. The server is `e2e/flows/api_server.ts` in the zkmoney-card repo.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { CardVaultContractArtifact } from "../../../sdk/src/card/CardVault"
import { signRequest } from "../../../sdk/src/card/cardCrypto"
import { deriveCardKeys } from "../../../sdk/src/card/cardKeys"
import { planVault, registrationBody } from "../../../sdk/src/card/vaultPlan"
import { CardApiError, createCardApi } from "../../src/card/cardApi"

const apiUrl = process.env.CARD_LIVE_API_URL
const program = process.env.CARD_LIVE_PROGRAM ? JSON.parse(process.env.CARD_LIVE_PROGRAM) : undefined

describe.skipIf(!apiUrl)("card api live (wallet code against the Card System)", () => {
  it("registers, applies, gets a card, locks, and co-signs within the ledger", async () => {
    const msk = Fr.random()
    const account = Fr.random().toString()
    const keys = await deriveCardKeys(msk, 0)
    const plan = await planVault({
      artifact: CardVaultContractArtifact,
      keys,
      account,
      program: {
        ...program,
        rateCap: BigInt(program.rateCap),
        userChangeDelay: BigInt(program.userChangeDelay),
        exitDelay: BigInt(program.exitDelay),
        perTxnCap: BigInt(program.perTxnCap),
        perDayCap: BigInt(program.perDayCap),
      },
    })
    const now = () => Math.floor(Date.now() / 1000)
    const api = createCardApi({
      baseUrl: apiUrl!,
      vault: plan.address,
      sign: (method, path, body, time) => signRequest(keys.apiKey, method, path, body, time),
      now,
    })
    // The Card System recomputes the address from the wallet's instance and constructor values.
    expect(await api.register(registrationBody(plan))).toEqual({ vault: plan.address, status: "registered" })
    // A request signed by another key is refused.
    const other = await deriveCardKeys(Fr.random(), 0)
    const forged = createCardApi({
      baseUrl: apiUrl!,
      vault: plan.address,
      sign: (m, p, b, t) => signRequest(other.apiKey, m, p, b, t),
      now,
    })
    await expect(forged.me()).rejects.toBeInstanceOf(CardApiError)

    const applied = await api.apply({ termsAcceptedAt: new Date().toISOString(), identityProof: { valid: true } })
    expect(applied.status).toBe("waiting_vault")
    // Stand-in for vault-sync: the Vault is deployed and its controller is the account.
    await fetch(`${apiUrl}/test/sync`, { method: "POST", body: JSON.stringify({ vault: plan.address, tokensCents: "10000" }) })
    await fetch(`${apiUrl}/test/ops`, { method: "POST" })
    const me = await api.me()
    expect(me.application?.status).toBe("approved")
    expect(me.cards).toHaveLength(1)

    const locked = await api.lock()
    expect(locked.locked).toBe(true)
    await api.unlock()

    const ok = await api.withdrawal(4_000n)
    expect(ok.ok).toBe(true)
    const over = await api.withdrawal(7_000n)
    expect(over.ok).toBe(false)
    if (!over.ok) expect(over.reason).toBe("above_withdrawable")
  }, 120_000)
})
