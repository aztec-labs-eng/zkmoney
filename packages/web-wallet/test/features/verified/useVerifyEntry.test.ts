/** Where the verify sheet is offered, by what the tier's limit would raise. */
import { act, createElement } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { parseUnits } from "viem"
import type { HeldCredential } from "@obsidion/sdk"
import { useVerifyEntry } from "@obsidion/wallet-features/flows/useVerifyEntry"
import { singleToken } from "../../support/depositTokens"
import { closeTestSession, defaultConfig, pageRoot } from "../../support/page"
import { answered } from "../../support/query"
import { openTestSession } from "../../support/session"
import { tierAt, VERIFIED_PROFILE, VERIFIED_TOKEN } from "../../support/verifiedDeployment"

/** Which entries an unverified account is offered under a tier of `limit` DAI. */
async function offersUnder(limit: string) {
  const session = openTestSession({
    config: {
      ...defaultConfig,
      features: { ...defaultConfig.features, verifiedDeposits: VERIFIED_PROFILE },
    },
    accountRecord: {},
    credential: answered<HeldCredential | null>(null),
    railPending: answered(false as const),
  })
  const tokens = answered(singleToken(VERIFIED_TOKEN))
  Object.assign(session.page, { depositTokens: () => tokens })
  Object.assign(session.page.chain, {
    oxideDeployment: answered(tierAt(parseUnits(limit, 18))),
  })
  const offers = { deposit: false, withdrawal: false }
  const Probe = () => {
    offers.deposit = !!useVerifyEntry(session, VERIFIED_TOKEN)
    offers.withdrawal = !!useVerifyEntry(session, VERIFIED_TOKEN, "withdrawal")
    return null
  }
  const root = pageRoot(document.createElement("div"))
  await act(async () => root.render(createElement(Probe)))
  // Neither entry shows until every read lands, and the deposit one always does then.
  await vi.waitFor(() => expect(offers.deposit).toBe(true))
  await act(async () => root.unmount())
  return offers
}

afterEach(closeTestSession)

it.each([
  ["1000", false],
  ["5000", false],
  ["20000", true],
])("offers it from a withdrawal under a tier of %s: %s", async (limit, withdrawal) => {
  expect(await offersUnder(limit)).toEqual({ deposit: true, withdrawal })
})
