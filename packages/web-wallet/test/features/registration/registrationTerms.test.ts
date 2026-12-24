/** The terms a registration's record carries, and the writes that change them. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { seedDeviceKeys, testPage, testCore, closeTestSession } from "../../support/page"
import type { PendingRegistrationRecord, RegistrationTerms, Session } from "@obsidion/front-core"
import { activeNamespace, switchSession } from "../../../src/session/session"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { registrationOffer } from "@obsidion/wallet-features/registration/registrationAsk"
import {
  rememberReissuedClaim,
  savingReissuedClaims,
} from "@obsidion/wallet-features/flows/registration/receivedClaims"
import { askRules } from "../../../src/app/askRules"
import { releaseLinkDeposit } from "@obsidion/wallet-features/flows/paylink/ticketContinuation"
import { checkpointRegistrationTerms } from "@obsidion/wallet-features/flows/onboarding/tagClaim"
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
afterEach(closeTestSession)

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

describe("a re-issued claim against the stored quote", () => {
  const stored = { deadline: 100, fee: "1", minDeposit: "10", feeWaived: true, proverTip: "7" }

  it("replaces the schedule when the claim prices the committed fee", async () => {
    const claim = {
      hold: { deadline: "500" },
      terms: earnedTerms({ fee: "1", minDeposit: "9", reduced: false }),
    }
    expect(
      await after(stored, (r) => rememberReissuedClaim(askRules, session.registrations, r, claim)),
    ).toEqual({
      ...stored,
      deadline: 500,
      minDeposit: "9",
      feeWaived: false,
    })
  })

  it("refreshes only the deadline when the claim carries no schedule", async () => {
    // Silence is not evidence the signed schedule was wrong.
    expect(
      await after(stored, (r) =>
        rememberReissuedClaim(askRules, session.registrations, r, { hold: { deadline: "500" } }),
      ),
    ).toEqual({
      ...stored,
      deadline: 500,
    })
  })

  it("keeps the stored quote when the claim prices another fee", async () => {
    const claim = { hold: { deadline: "500" }, terms: earnedTerms({ fee: "2" }) }
    expect(
      await after(stored, (r) => rememberReissuedClaim(askRules, session.registrations, r, claim)),
    ).toEqual(stored)
  })

  it("is saved for a caller that hears no outcome, such as a broadcast's rebuild", async () => {
    const claim = nameClaim({ deadline: "500" })
    const signDeps = { accountService: { signDomain: async () => claim } } as never
    expect(
      await after(stored, (r) =>
        savingReissuedClaims(
          askRules,
          session.registrations,
          r,
          signDeps,
        ).accountService.signDomain({} as never),
      ),
    ).toEqual({ ...stored, deadline: 500 })
  })

  it("keeps the campaign expectation through a renewal", async () => {
    const claim = { hold: { deadline: "500" }, terms: earnedTerms({ fee: "1", reduced: false }) }
    expect(
      await after({ deadline: 0, earnedExpected: true }, (r) =>
        rememberReissuedClaim(askRules, session.registrations, r, claim),
      ),
    ).toMatchObject({ earnedExpected: true, deadline: 500 })
  })
})

describe("a link-funded registration's binding", () => {
  const bound = {
    deadline: 1_000,
    fee: "1",
    minDeposit: "0",
    feeWaived: true,
    paylinkFunded: true,
    paylinkId: "id:link",
  }

  it("blocks on a renewal the link cannot pay, holds through one with no schedule, lifts on a ticket", async () => {
    const record = pendingRecord({ fee: "1", terms: bound })
    await seedRegistration(record)
    const read = async () => (await storedRegistration(SIPA))!
    const settle = () => new Promise((r) => setTimeout(r, 0))
    const refused = rememberReissuedClaim(askRules, session.registrations, record, {
      hold: { deadline: "1300" },
      terms: earnedTerms({ fee: "1", minDeposit: "0" }),
    })
    await settle()
    expect(refused.ticketRefused).toBe(true)
    expect(registrationOffer((await read()).terms)).toMatchObject({
      funding: "paylink",
      blocked: true,
    })
    expect(
      rememberReissuedClaim(askRules, session.registrations, await read(), {
        hold: { deadline: "1400" },
      }).ticketRefused,
    ).toBe(false)
    await settle()
    expect((await read()).terms).toMatchObject({ deadline: 1400, paylinkBlocked: true })
    const renewed = rememberReissuedClaim(askRules, session.registrations, await read(), {
      hold: { deadline: "1500" },
      terms: earnedTerms({ fee: "1", minDeposit: "0", ticket: true }),
    })
    await settle()
    expect(renewed.ticketRefused).toBe(false)
    expect((await read()).terms?.paylinkBlocked).toBe(false)
    expect(registrationOffer((await read()).terms)).toMatchObject({
      funding: "paylink",
      blocked: false,
    })
  })

  it("blocks on a renewal pricing another fee, keeping the stored quote", async () => {
    const claim = { hold: { deadline: "1300" }, terms: earnedTerms({ fee: "2", ticket: true }) }
    expect(
      await after(bound, (r) => rememberReissuedClaim(askRules, session.registrations, r, claim)),
    ).toEqual({
      ...bound,
      paylinkBlocked: true,
    })
  })

  it("drops every field that binds a deposit link on its release", async () => {
    const terms = { deadline: 1_000, fee: "1", minDeposit: "0" }
    const linked = {
      ...terms,
      paylinkFunded: true,
      paylinkDeposit: true,
      paylinkPastUser: true,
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
      rememberReissuedClaim(askRules, session.registrations, r, short)
    expect(await reported(() => after({ deadline: 100, fee: "1" }, write))).toEqual(floorReport)
  })

  it("reports itself as a first claim's terms go durable", async () => {
    const checkpoint = () =>
      checkpointRegistrationTerms(askRules, short, { earnedExpected: false, ticket: null })
    expect(await reported(checkpoint)).toEqual(floorReport)
  })
})
