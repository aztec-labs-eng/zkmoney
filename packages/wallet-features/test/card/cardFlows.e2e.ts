import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import {
  applyForCard,
  cardClientOf,
  ensureCard,
  loadCardProgram,
  setCardLock,
} from "../../src/flows/card/cardFlows.js"

const urls = {
  cardApi: process.env.CARD_API_URL ?? "",
  accountApi: process.env.ACCOUNT_API_URL ?? "",
}
const rain = process.env.CARD_RAIN_URL ?? ""

/** A session with a fixed account secret, as the signed-in session's `auth.getSecretKey()` gives it. */
function sessionOf(msk: Fr) {
  return { auth: { getSecretKey: async () => msk }, urls, fetch, now: () => Date.now() }
}

async function authorize(cardId: string, amount: number) {
  const response = await fetch(`${rain}/control/authorize`, {
    method: "POST",
    body: JSON.stringify({ cardId, amount }),
  })
  return (await response.json()) as { approved: boolean }
}

describe.runIf(urls.cardApi !== "")("card flows against the Card System", () => {
  it("applies, issues, locks and unlocks through the wallet's card flows", async () => {
    const session = sessionOf(Fr.random())
    const program = await loadCardProgram(session)
    expect(program.sealingKey.length).toBeGreaterThan(100)
    expect(
      await applyForCard(session, {
        fields: { firstName: "Ada", lastName: "Lovelace" },
        kycProofHash: "0xproof",
        accepted: ["esign", "cardholder", "fees"],
      }),
    ).toBe("approved")
    let card = await ensureCard(session)
    for (let i = 0; i < 20 && card?.status !== "active"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      card = await ensureCard(session)
    }
    expect(card?.status).toBe("active")
    const cardId = card?.card_id ?? ""
    // The card has no Vault yet, so the Authorizer declines (System FR 15).
    expect((await authorize(cardId, 100)).approved).toBe(false)
    expect((await setCardLock(session, cardId, true)).locked).toBe(true)
    const client = await cardClientOf(session)
    expect((await client.cards()).cards[0].user_locked).toBe(true)
    expect((await setCardLock(session, cardId, false)).locked).toBe(false)
  })

  it("refuses another account's card", async () => {
    const owner = sessionOf(Fr.random())
    await applyForCard(owner, {
      fields: { lastName: "Owner" },
      kycProofHash: "0xa",
      accepted: ["esign"],
    })
    const card = await ensureCard(owner)
    const other = sessionOf(Fr.random())
    await expect(setCardLock(other, card?.card_id ?? "x", true)).rejects.toMatchObject({
      status: 404,
    })
  })
})
