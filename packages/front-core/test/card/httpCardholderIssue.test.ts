// @vitest-environment node
// Only for the December 10 2026 demo: an approved application with no card names the provider.
import { describe, expect, it } from "vitest"
import { httpCardholderService } from "../../src/card/httpCardholder"

const CALLER = `0x${"11".repeat(32)}`

/** A card API that approved the application, and whose provider issued no card. */
const fetchOf =
  (card: { status: number; body: unknown }): typeof globalThis.fetch =>
  async (input) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    const answer =
      path === "/card/applications" ? { status: 200, body: { status: "approved" } } : card
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { "Content-Type": "application/json" },
    })
  }

const serviceOf = (fetch: typeof globalThis.fetch) =>
  httpCardholderService(
    {
      cardholderApiUrl: "https://card-api.example",
      waitlistUrl: "https://card-api.example/waitlist",
      auth: "sandbox",
    },
    { fetch, caller: () => CALLER },
  )

describe("issueCard", () => {
  it("names the provider when an approved application has no card", async () => {
    const service = serviceOf(fetchOf({ status: 404, body: { error: "no_card" } }))
    await expect(service.issueCard()).rejects.toMatchObject({ code: "card.providerFailed" })
  })

  it("keeps any other error of the card read", async () => {
    const service = serviceOf(fetchOf({ status: 403, body: { error: "not_owner" } }))
    await expect(service.issueCard()).rejects.toMatchObject({ code: "card.notFound" })
  })
})
