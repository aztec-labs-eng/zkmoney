/**
 * The deposit sheets follow the registrations: an address retired while one is open drops the top-up
 * advice, and while the registrations cannot be read neither sheet advises a top-up.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  memoryStore,
  passThroughScreener,
  type PendingRegistrationRecord,
  type RecordSet,
  type Session,
  type SipaDeposit,
} from "@obsidion/front-core"
import { ScreeningProvider } from "@obsidion/front-core/react"
import { RETIRED_CAUSE } from "@obsidion/wallet-features/deposit/unsweepableCopy"
import { DepositDetailModal } from "../../../../src/ui/parts/DepositDetailModal/DepositDetailModal"
import { DepositExitModal } from "../../../../src/ui/deposit/DepositExitModal/DepositExitModal"
import { openTestSession } from "../../../support/session"
import { closeTestSession, pageRoot, testScreenings } from "../../../support/page"
import { seedRegistration, storedRegistration } from "../../../support/registrationFixtures"

const SIPA = "0x00000000000000000000000000000000000000c3"
const deposit = {
  sipaAddress: SIPA,
  phase: "recoverable",
  intent: "registration",
  tokenAddress: "0x00000000000000000000000000000000000000da",
  tokenSymbol: "DAI",
  amount: "1",
  feeAmount: "2",
  messageSecret: "0x01",
  startTime: 1,
} as unknown as SipaDeposit
const registration = {
  sipaAddress: SIPA,
  tag: "alice",
  phase: "awaiting_deposit",
  retries: 0,
  startTime: 1,
} as unknown as PendingRegistrationRecord

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = pageRoot(host)
})
afterEach(async () => {
  act(() => root.unmount())
  host.remove()
  await closeTestSession()
})

/** Stands a registrations view in for the session's own, as a failed load leaves it. */
function failedRegistrations(session: Session) {
  const view = memoryStore<RecordSet<PendingRegistrationRecord>>({
    records: [],
    loaded: false,
    failed: true,
  })
  Object.defineProperty(session, "registrations", {
    configurable: true,
    value: { ...session.registrations, view: view.readonly },
  })
  return view
}

const detail = (session: Session) => (
  <DepositDetailModal session={session} record={deposit} readsFills={false} onClose={() => {}} />
)
const exit = () => (
  <ScreeningProvider screenings={testScreenings(passThroughScreener)}>
    <DepositExitModal record={deposit} reason="unsweepable" canSweep={false} onClose={() => {}} />
  </ScreeningProvider>
)
const note = () => document.querySelector(".ww-sheet__note")?.textContent ?? null
const reason = () => document.querySelector('[data-testid="exit-reason"]')?.textContent ?? null

describe("the deposit detail", () => {
  it("drops the top-up advice once the address is retired, without reopening", async () => {
    const session = openTestSession()
    await seedRegistration(registration)
    await vi.waitFor(async () => expect(await storedRegistration(SIPA)).not.toBeNull())
    act(() => root.render(detail(session)))
    expect(note()).toBeTruthy()
    expect(note()).not.toContain(RETIRED_CAUSE)

    await act(() => seedRegistration({ ...registration, retiredAt: 2 }))
    await vi.waitFor(() => expect(note()).toContain(RETIRED_CAUSE))
  })

  it("holds its advice while the registrations cannot be read", async () => {
    const session = openTestSession()
    const view = failedRegistrations(session)
    act(() => root.render(detail(session)))
    expect(note()).toBeNull()

    await act(async () =>
      view.set({ records: [{ ...registration, retiredAt: 2 }], loaded: true, failed: false }),
    )
    expect(note()).toContain(RETIRED_CAUSE)
  })
})

describe("the exit sheet", () => {
  it("holds its advice while the registrations cannot be read", async () => {
    const view = failedRegistrations(openTestSession())
    act(() => root.render(exit()))
    expect(reason()).toBe("")

    await act(async () =>
      view.set({ records: [{ ...registration, retiredAt: 2 }], loaded: true, failed: false }),
    )
    expect(reason()).toContain(RETIRED_CAUSE)
  })
})
