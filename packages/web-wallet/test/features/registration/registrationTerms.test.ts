/** The terms a registration's record carries, and the writes that change them. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { seedDeviceKeys, testPage, testCore } from "../../support/page"
import {
  rememberReissuedClaim,
  type PendingRegistrationRecord,
  type RegistrationTerms,
} from "@obsidion/front-core"
import {
  activeNamespace,
  closeSession,
  switchSession,
  type Session,
} from "../../../src/session/session"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { reportShortAsk } from "../../../src/config/registrationAsks"
import { releaseLinkDeposit } from "../../../src/features/paylink/ticketContinuation"
import { checkpointRegistrationTerms } from "../../../src/features/onboarding/oxideOnboarding"
import {
  SIPA,
  dai,
  earnedTerms,
  nameClaim,
  pendingRecord,
  seedRegistration,
  storedRegistration,
} from "../../support/registrationFixtures"

/** The session each test opens. */
let session: Session
beforeEach(async () => {
  await seedDeviceKeys({ storageId: "a1" })
  session = switchSession(activeNamespace(testCore().device), pageSessionDeps(testPage()))
  await session.registrations.ready
})
afterEach(closeSession)

/** Seeds a record with `terms`, and reads back what the store holds after `write`. */
async function after(
  terms: RegistrationTerms,
  write: (record: PendingRegistrationRecord) => unknown,
  over: Partial<PendingRegistrationRecord> = {},
) {
  const record = pendingRecord({ fee: "1", terms, ...over })
  await seedRegistration(record)
  await write(record)
  // The terms writes commit on their own; the next read follows the last one.
  await new Promise((r) => setTimeout(r, 0))
  return (await storedRegistration(SIPA))?.terms
}

describe("a link-funded registration's binding", () => {
  it("drops every field that binds a deposit link on its release", async () => {
    const terms = { deadline: 1_000, fee: "1", minDeposit: "0" }
    const linked = {
      ...terms,
      paylinkFunded: true,
      paylinkDeposit: true,
      paylinkId: "id:link",
      paylinkAmount: "9",
      paylinkSender: "bob",
      paylinkBlocked: true,
      proverTip: "3",
      speed: "faster" as const,
    }
    expect(await after(linked, (r) => releaseLinkDeposit(session, r))).toEqual(terms)
  })

  it("owes a settled tag's broadcast when its deposit link is released", async () => {
    const linked = { deadline: 1, paylinkFunded: true, paylinkDeposit: true, paylinkId: "id:link" }
    await after(linked, (r) => releaseLinkDeposit(session, r), {
      broadcast: false,
      tagConfirmed: true,
    })
    expect((await session.sipaDeposits.get(SIPA))?.broadcast).toMatchObject({
      kind: "registration",
      state: "queued",
    })
  })
})

describe("a signed schedule above the standard ask", () => {
  // Signed terms outrank the deployment's schedule, so no schedule read sees them.
  const short = nameClaim({ terms: earnedTerms({ fee: "1", minDeposit: String(dai(1_000)) }) })
  const reported = async (write: () => unknown) => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await write()
      return report.mock.calls.map(([message]) => String(message))
    } finally {
      report.mockRestore()
    }
  }
  const floorReport = [expect.stringContaining("VITE_REGISTRATION_ASK_DEPOSIT_TOTAL")]

  it("reports itself as a re-issued claim brings it", async () => {
    const write = (r: PendingRegistrationRecord) =>
      rememberReissuedClaim(session.registrations, r, short, reportShortAsk)
    expect(await reported(() => after({ deadline: 100, fee: "1" }, write))).toEqual(floorReport)
  })

  it("reports itself as a first claim's terms go durable", async () => {
    const checkpoint = () =>
      checkpointRegistrationTerms(short, { earnedExpected: false, ticket: null })
    expect(await reported(checkpoint)).toEqual(floorReport)
  })
})
