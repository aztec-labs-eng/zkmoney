/** The address sheet of a verified account while its verified address is prepared. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { SipaIntentName } from "@obsidion/core/oxide"
import {
  memoryStore,
  passThroughScreener,
  type DepositDisplayFacts,
  type DepositQuoteRail,
  type QueryFactory,
} from "@obsidion/front-core"
import { ScreeningProvider } from "@obsidion/front-core/react"
import sheetCopy from "@obsidion/wallet-features/deposit/DepositAddressSheet/DepositAddressSheet.copy"
import type { DepositScreenVerified } from "@obsidion/wallet-features/flows/deposit/depositScreenFlow"
import { selectCredential } from "@obsidion/wallet-features/verified/credential"
import { closeTestSession, pageRoot, testScreenings } from "../../support/page"
import {
  VERIFIED_DEPLOYMENT,
  VERIFIED_PROFILE,
  VERIFIED_TOKEN,
} from "../../support/verifiedDeployment"

const rail = vi.hoisted(() => ({ verified: undefined as DepositScreenVerified | undefined }))
/** The verified route's coin, `VERIFIED_TOKEN`: a mock factory cannot import it. */
const facts = vi.hoisted(() => ({
  fee: "0.25",
  token: `0x${"d".repeat(40)}` as Address,
  sweepFeeAtomic: 250_000_000_000_000_000n,
  txAmountCap: 50_000n * 10n ** 18n,
}))
const read = <T,>(value: T) =>
  memoryStore({ status: "ready" as const, value, refreshing: false }).readonly

/** The reads of an account with a valid credential, whose fill is still at work. */
const preparing = (): DepositScreenVerified => ({
  addresses: { depositAddress: async () => null },
  deployment: read(VERIFIED_DEPLOYMENT),
  profile: VERIFIED_PROFILE,
  credential: read({ validUntil: Math.floor(Date.now() / 1000) + 90 * 86_400 }),
  standing: selectCredential,
  fill: {
    since: memoryStore(0).readonly,
    request: () => {},
    run: memoryStore(undefined).readonly,
  },
  operations: memoryStore({ records: [], loaded: true, failed: false }).readonly,
  paid: memoryStore<ReadonlySet<string>>(new Set()).readonly,
  wallClock: memoryStore(Date.now()).readonly,
})

vi.mock("../../../../front-core/src/engine/deposits/depositTokens", async (importOriginal) => {
  const { mockLoadDepositFacts, singleToken } = await import("../../support/depositTokens")
  return mockLoadDepositFacts(importOriginal, () => singleToken(facts.token))
})
vi.mock("@obsidion/wallet-features/flows/depositVerified", () => ({
  depositScreenVerified: () => rail.verified,
}))
vi.mock("../../../../front-core/src/engine/deposits/depositQuotes", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  depositQuotes: (query: QueryFactory) => {
    const quote = query<[Address, SipaIntentName, DepositQuoteRail], DepositDisplayFacts>(
      "depositQuote",
      {
        load: async (_token, _intent, on) =>
          on === "verified" ? { ...facts, verifiedCeiling: 20_000n * 10n ** 18n } : facts,
        stale: 0,
      },
    )
    return (token: Address, intent: SipaIntentName, on: DepositQuoteRail = "plain") =>
      quote(token, intent, on)
  },
}))

const { DepositScreen } = await import("../../../src/ui/deposit/DepositScreen/DepositScreen")
const { setIdentity } = await import("../../support/identity")
const { openDepositSheet } = await import("../../support/depositFlow")
const { openTestSession } = await import("../../support/session")
const { fakeCapacityStore } = await import("../../support/fakeCapacity")

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  rail.verified = preparing()
  await openTestSession({
    // Capacity well under the ceiling: it meters no verified deposit.
    capacity: fakeCapacityStore({
      availableAtomic: 700n * 10n ** 18n,
      readFails: false,
      epoch: 0,
      rowTokens: [],
    }),
    wallet: {},
    contractService: {},
    sipaAddresses: { depositAddress: vi.fn(async () => null) },
    primed: { tuple: { token: VERIFIED_TOKEN } as never },
  }).registrations.ready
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
