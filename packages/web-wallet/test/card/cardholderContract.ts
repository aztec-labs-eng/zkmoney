/**
 * The cases every `CardholderService` meets: the demo fake (demoCard.test.ts) and the HTTP adapter
 * against the sandbox's card services (cardholder.sandbox.test.ts). Thus the fake the screens run
 * on cannot drift from the services.
 */
import { expect, it } from "vitest"
import { DEPLOYED_SANDBOX_KYC_PROOF, type CardholderService } from "@obsidion/front-core"

/** One fresh cardholder: the service as that caller sees it, and the provider's decision on its application. */
export interface CardholderWorld {
  service: CardholderService
  decide(approved: boolean): Promise<void>
}

/** A phone number no other applicant has: the provider refuses a second applicant with the same one. */
const phoneNumber = () => `+5215${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`

const application = () => ({
  proof: DEPLOYED_SANDBOX_KYC_PROOF,
  address: { country: "MX", town: "Ciudad de México", formattedAddress: "Av. Reforma 222, 06600" },
  email: "ana@example.com",
  phoneNumber: phoneNumber(),
})

export function cardholderContract(open: () => Promise<CardholderWorld>) {
  it("says which countries the program issues cards in", async () => {
    const { service } = await open()
    expect([await service.isEligible("MX"), await service.isEligible("US")]).toEqual([true, false])
  })

  it("puts an email on the waitlist of a region", async () => {
    const { service } = await open()
    await expect(service.joinWaitlist("ana@example.com", "US")).resolves.toBeUndefined()
  })

  it("refuses a card call before the provider approves, and a second application", async () => {
    const { service } = await open()
    expect(await service.applicationStatus()).toBe("none")
    // The services either refuse the caller or give no card: the screens read cards only after approval.
    const before = await service.listCards().catch((error: unknown) => error)
    if (Array.isArray(before)) expect(before).toEqual([])
    else expect(before).toMatchObject({ code: "card.noCardAccount" })
    await service.apply(application())
    expect(await service.applicationStatus()).toBe("pending")
    await expect(service.apply(application())).rejects.toMatchObject({
      code: "card.applicationExists",
    })
  })

  it("issues one card after approval, locks it, and replaces it for good", async () => {
    const { service, decide } = await open()
    await service.apply(application())
    await decide(true)
    expect(await service.applicationStatus()).toBe("approved")
    const card = await service.issueCard()
    expect(card).toMatchObject({ status: "active", locked: false })
    expect((await service.issueCard()).cardId).toBe(card.cardId)
    expect((await service.listTransactions(card.cardId)).rows).toEqual([])
    expect((await service.lock(card.cardId)).locked).toBe(true)
    expect((await service.unlock(card.cardId)).locked).toBe(false)
    const next = await service.replace(card.cardId)
    expect(next.cardId).not.toBe(card.cardId)
    // The User-Provider Proxy gives the live card only; the demo fake keeps the cancelled one too.
    const after = (await service.listCards()).map((c) => [c.cardId, c.status])
    expect(after.at(-1)).toEqual([next.cardId, "active"])
    expect(after.filter(([, status]) => status === "active")).toHaveLength(1)
    await expect(service.lock(card.cardId)).rejects.toMatchObject({ code: "card.notAllowed" })
  })
}
