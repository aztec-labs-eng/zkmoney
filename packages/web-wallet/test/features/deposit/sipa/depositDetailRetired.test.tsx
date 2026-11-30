/** The deposit detail follows the registrations: an address retired while it is open drops the top-up advice. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { PendingRegistrationRecord, SipaDeposit } from "@obsidion/front-core"
import { RETIRED_CAUSE } from "@obsidion/wallet-features/deposit/unsweepableCopy"
import { DepositDetailModal } from "../../../../src/ui/parts/DepositDetailModal/DepositDetailModal"
import { openTestSession } from "../../../support/session"
import { closeTestSession, pageRoot } from "../../../support/page"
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

it("drops the top-up advice once the address is retired, without reopening", async () => {
  const session = openTestSession()
  await seedRegistration(registration)
  await vi.waitFor(async () => expect(await storedRegistration(SIPA)).not.toBeNull())
  act(() =>
    root.render(
      <DepositDetailModal
        session={session}
        record={deposit}
        readsFills={false}
        onClose={() => {}}
      />,
    ),
  )
  const note = () => document.querySelector(".ww-sheet__note")?.textContent ?? ""
  expect(note()).not.toBe("")
  expect(note()).not.toContain(RETIRED_CAUSE)

  await act(() => seedRegistration({ ...registration, retiredAt: 2 }))
  await vi.waitFor(() => expect(note()).toContain(RETIRED_CAUSE))
})
