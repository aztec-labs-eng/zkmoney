// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  createRegistrations,
  createSipaDeposits,
  memoryBackend,
  openDatabase,
  REGISTRATION_ROUTES,
  type PendingRegistrationRecord,
  type RegistrationEvent,
  type RegistrationStart,
} from "@obsidion/front-core"
import { ONBOARDING_EVENT_PROPS } from "../../../../backend/zkmoney-api/src/routes/events"
import { registrationFunnel } from "../../../src/features/registration/registrationFunnel"
import { pendingRecord, SIPA } from "../../support/registrationFixtures"

/** A store that reports its commits to a recorded funnel. */
async function funnel() {
  const fired: [string, Record<string, unknown>?][] = []
  const db = openDatabase(memoryBackend())
  const store = createRegistrations({
    db,
    legacy: db,
    deposits: createSipaDeposits({ db, account: true, now: () => Date.now() }),
    account: true,
    committed: registrationFunnel(
      (event, props) => void fired.push(props ? [event, props] : [event]),
    ),
    now: () => Date.now(),
  })
  await store.ready
  return { store, fired }
}

const { phase, broadcast, retries, startTime, ...start } = pendingRecord()
void phase
void broadcast
void retries
void startTime
const started = (
  over: Partial<RegistrationStart> = {},
  terms?: PendingRegistrationRecord["terms"],
) => ({ type: "started", record: { ...start, ...over }, route: "past_user", terms } as const)

describe("the registration funnel", () => {
  it("reports a funding once when a refund on the same address is funded again", async () => {
    const { store, fired } = await funnel()
    await store.start(started())
    await store.apply(SIPA, { type: "funded" })
    const entry = {
      sipaAddress: SIPA,
      recoveryTxHash: `0x${"7e".repeat(32)}` as const,
      amount: "5",
    }
    await store.apply(SIPA, { type: "refunded", txHash: entry.recoveryTxHash, amount: "5", entry })
    await store.apply(SIPA, { type: "funded" })
    expect(fired.filter(([event]) => event === "registration_deposit_funded")).toHaveLength(1)
  })

  it("reports each lap once, from the write that first sets it", async () => {
    const { store, fired } = await funnel()
    await store.start(started())
    const events: RegistrationEvent[] = [
      { type: "funded" },
      { type: "funded" },
      { type: "swept", txHash: `0x${"5e".repeat(32)}` },
      { type: "swept", txHash: `0x${"5e".repeat(32)}` },
    ]
    for (const event of events) await store.apply(SIPA, event)
    expect(fired.map(([event]) => event)).toEqual([
      "registration_deposit_shown",
      "registration_deposit_funded",
      "registration_deposit_swept",
    ])
    expect(fired[0]).toEqual(["registration_deposit_shown", { route: "past_user" }])
    expect(fired[1][1]).toEqual({ duration_ms: expect.any(Number) })
    expect(fired[2][1]).toEqual({ duration_ms: expect.any(Number) })
  })

  it("reports a lapse once, with the phase it lapsed in", async () => {
    const { store, fired } = await funnel()
    await store.start(started())
    await store.apply(SIPA, { type: "lapsed" })
    await store.apply(SIPA, { type: "lapsed" })
    expect(fired.slice(1)).toEqual([["registration_lapsed", { phase: "awaiting_deposit" }]])
  })

  it("shows no address for a ticket signup, whose link funds it", async () => {
    const { store, fired } = await funnel()
    await store.start(started({}, { deadline: 1, paylinkFunded: true, paylinkId: "link" }))
    expect(fired).toEqual([])
  })

  it("shows a reopened address no second time", async () => {
    const { store, fired } = await funnel()
    await store.start(started())
    await store.apply(SIPA, { type: "abandoned" })
    await store.start(started())
    expect(fired.filter(([e]) => e === "registration_deposit_shown")).toHaveLength(1)
  })

  it("reports only routes the onboarding projection keeps", () => {
    const spec = ONBOARDING_EVENT_PROPS.get("registration_deposit_shown")?.route
    expect(spec?.kind === "enum" ? [...spec.values].sort() : []).toEqual(
      [...REGISTRATION_ROUTES].sort(),
    )
  })
})
