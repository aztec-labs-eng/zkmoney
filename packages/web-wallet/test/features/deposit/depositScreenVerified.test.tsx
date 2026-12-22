/** The address sheet of a verified account while its verified address is prepared. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, it } from "vitest"
import type { Address } from "viem"
import type { SipaIntentName } from "@obsidion/core/oxide"
import type { HeldCredential } from "@obsidion/sdk"
import {
  memoryStore,
  passThroughScreener,
  type DepositDisplayFacts,
  type DepositQuoteRail,
} from "@obsidion/front-core"
import { ScreeningProvider } from "@obsidion/front-core/react"
import sheetCopy from "@obsidion/wallet-features/deposit/DepositAddressSheet/DepositAddressSheet.copy"
import { DepositScreen } from "../../../src/ui/deposit/DepositScreen/DepositScreen"
import { openDepositSheet } from "../../support/depositFlow"
import { singleToken } from "../../support/depositTokens"
import { fakeCapacityStore } from "../../support/fakeCapacity"
import { setIdentity } from "../../support/identity"
import { closeTestSession, defaultConfig, pageRoot, testScreenings } from "../../support/page"
import { answered, testQuery } from "../../support/query"
import { openTestSession } from "../../support/session"
import {
  VERIFIED_DEPLOYMENT,
  VERIFIED_PROFILE,
  VERIFIED_TOKEN,
} from "../../support/verifiedDeployment"

const FACTS: DepositDisplayFacts = {
  fee: "0.25",
  token: VERIFIED_TOKEN,
  sweepFeeAtomic: 250_000_000_000_000_000n,
  txAmountCap: 50_000n * 10n ** 18n,
}

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  const session = openTestSession({
    config: {
      ...defaultConfig,
      features: { ...defaultConfig.features, verifiedDeposits: VERIFIED_PROFILE },
    },
    // Capacity well under the ceiling: it meters no verified deposit.
    capacity: fakeCapacityStore({ availableAtomic: 700n * 10n ** 18n }),
    wallet: {},
    contractService: {},
    accountRecord: {},
    sipaAddresses: { depositAddress: async () => null },
  })
  const quote = testQuery()<[Address, SipaIntentName, DepositQuoteRail], DepositDisplayFacts>(
    "depositQuote",
    {
      load: async (_token, _intent, rail) =>
        rail === "verified" ? { ...FACTS, verifiedCeiling: 20_000n * 10n ** 18n } : FACTS,
      stale: 0,
    },
  )
  const tokens = answered(singleToken(VERIFIED_TOKEN))
  Object.assign(session.page, {
    depositTokens: () => tokens,
    depositQuote: (token: Address, intent: SipaIntentName, rail: DepositQuoteRail = "plain") =>
      quote(token, intent, rail),
  })
  Object.assign(session.page.chain, { oxideDeployment: answered(VERIFIED_DEPLOYMENT) })
  // A valid credential, with the fill still at work on the address.
  const credential = answered<HeldCredential | null>({
    validUntil: Math.floor(Date.now() / 1000) + 90 * 86_400,
  })
  const verifiedFill = {
    since: memoryStore(0).readonly,
    request: () => {},
    run: memoryStore(undefined).readonly,
  }
  for (const [name, value] of Object.entries({ credential, verifiedFill }))
    Object.defineProperty(session, name, { configurable: true, value })
  await session.registrations.ready
  await setIdentity({ handle: "alice", address: `0x${"cd".repeat(32)}`, claimedAt: 1 })
  container = document.body.appendChild(document.createElement("div"))
  root = pageRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  await closeTestSession()
})

it("shows a verified account its own limit and how long the address takes", async () => {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ScreeningProvider screenings={testScreenings(passThroughScreener)}>
          <DepositScreen />
        </ScreeningProvider>
      </MemoryRouter>,
    ),
  )
  await openDepositSheet("DAI")

  const sheet = document.querySelector(".ww-deposit-sheet")!
  expect(sheet.textContent).toContain(sheetCopy.title.creating)
  expect(sheet.textContent).toContain(sheetCopy.verified.waiting)
  expect(document.querySelector("[data-testid='address-limits']")!.textContent).toContain(
    "Up to $20,000 per deposit",
  )
})
