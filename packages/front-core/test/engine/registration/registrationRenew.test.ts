// @vitest-environment node
/** A retired address in the registrations Store: its renewal, and the rail it leaves behind. */

import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import type { PendingRegistrationRecord } from "../../../src/engine/registration/registrationRecord"
import {
  BACKUP,
  OTHER_SIPA,
  OWNER,
  SIPA,
  TICKET_TERMS,
  recordAt,
  registrationStore,
} from "../../oxide/oxideRegistrationFakes"

/** The retired address. The current deployment derives `SIPA` for its record. */
const MOVED = "0x00000000000000000000000000000000000000b9" as Address
const TX = `0x${"ee".repeat(32)}` as Hex
const OWED = { kind: "registration", source: { type: "registration", account: OWNER } } as const
const retired = (over: Partial<PendingRegistrationRecord> = {}) =>
  recordAt({ sipaAddress: MOVED, retiredAt: 5, ...over })

type Stores = ReturnType<typeof registrationStore>
const jobAt = async ({ sipaDeposits }: Stores, address: string) =>
  (await sipaDeposits.get(address))?.broadcast

describe("registrations.renew", () => {
  it("opens the registration at the derived address with what it committed, and closes the retired one", async () => {
    const terms = { deadline: 9, fee: "1", minDeposit: "5" }
    const refundedEntry = { sipaAddress: OTHER_SIPA, recoveryTxHash: TX, amount: "7" }
    const moved = retired({
      terms,
      route: "invite",
      backup: BACKUP,
      refundedEntry,
      retries: 3,
      lapsedAt: 4,
      // The address it replaced published under another deployment's rail.
      replaced: { sipaAddress: OTHER_SIPA, refunded: true, broadcastSpent: true },
    })
    const stores = registrationStore([moved])

    const renewed = await stores.registrations.renew(MOVED, SIPA)
    expect(renewed).toEqual(await stores.at(SIPA))
    const { account, tag, nameHash, l2Address, r1Key, credentialId, l1ChainId, fee, depositToken } =
      moved
    expect(renewed).toEqual({
      ...{ account, tag, nameHash, l2Address, r1Key, credentialId, l1ChainId, fee, depositToken },
      sipaAddress: SIPA,
      backup: BACKUP,
      refundedEntry,
      replaced: { sipaAddress: OTHER_SIPA, refunded: true, broadcastSpent: false },
      terms,
      route: "invite",
      tagConfirmed: true,
      phase: "awaiting_deposit",
      broadcast: false,
      retries: 0,
      startTime: expect.any(Number),
    })
    expect(await stores.at(MOVED)).toMatchObject({
      phase: "replaced",
      endTime: expect.any(Number),
      retiredAt: 5,
    })
    expect(await jobAt(stores, SIPA)).toMatchObject({ ...OWED, state: "queued" })
  })

  it.each<[string, Partial<PendingRegistrationRecord>]>([
    ["a tag the user has not settled", { broadcast: false }],
    // Its link's claim publishes the address.
    ["a ticket signup", { broadcast: false, tagConfirmed: true, terms: TICKET_TERMS }],
  ])("owes the derived address no broadcast for %s", async (_, over) => {
    const stores = registrationStore([retired(over)])

    expect(await stores.registrations.renew(MOVED, SIPA)).toMatchObject({ sipaAddress: SIPA })
    expect(await jobAt(stores, SIPA)).toBeUndefined()
  })

  it.each<[string, PendingRegistrationRecord[]]>([
    ["no record", []],
    ["a closed record", [retired({ phase: "failed_terminal", endTime: 1 })]],
  ])("moves nothing from an address with %s", async (_, records) => {
    const stores = registrationStore(records)

    expect(await stores.registrations.renew(MOVED, SIPA)).toBeUndefined()
    expect(await stores.at(SIPA)).toBeNull()
  })

  it("moves nothing once the saved record holds a payment, whatever its caller read before", async () => {
    const stores = registrationStore([retired()])
    const submittedFunding = { txHash: TX, at: 1 }
    await stores.registrations.apply(MOVED, { type: "fundingSubmitted", tx: submittedFunding })

    expect(await stores.registrations.renew(MOVED, SIPA)).toBeUndefined()
    expect(await stores.at(MOVED)).toMatchObject({ phase: "awaiting_deposit", submittedFunding })
    expect(await stores.at(SIPA)).toBeNull()
    expect(await jobAt(stores, SIPA)).toBeUndefined()
  })
})

describe("registrations.oweRenewal", () => {
  it.each<[string, (stores: Stores) => Promise<unknown>]>([
    ["with no broadcast", async () => {}],
    [
      "whose broadcast landed",
      async ({ sipaDeposits }) => {
        await sipaDeposits.oweBroadcast(MOVED, OWED)
        await sipaDeposits.apply(MOVED, { type: "broadcastLanded" })
      },
    ],
  ])("queues the broadcast of a retired address %s", async (_, arrange) => {
    const stores = registrationStore([retired()])
    await arrange(stores)

    await stores.registrations.oweRenewal(MOVED)
    expect(await jobAt(stores, MOVED)).toMatchObject({ ...OWED, state: "queued", failures: 0 })
  })

  it("leaves a broadcast that is already owed as it is", async () => {
    const stores = registrationStore([retired()])
    await stores.sipaDeposits.oweBroadcast(MOVED, OWED)
    await stores.sipaDeposits.apply(MOVED, {
      type: "broadcastFailed",
      failure: { code: "deposit.broadcastFailed" },
      at: 1,
    })
    const before = await jobAt(stores, MOVED)

    await stores.registrations.oweRenewal(MOVED)
    expect(await jobAt(stores, MOVED)).toEqual(before)
  })

  it.each<[string, PendingRegistrationRecord]>([
    ["is not retired", recordAt({ sipaAddress: MOVED })],
    ["funds reached", retired({ phase: "funded", fundedAt: 1 })],
    ["funds left for", retired({ submittedFunding: { txHash: TX, at: 1 } })],
    ["has no settled tag", retired({ broadcast: false })],
    ["closed", retired({ phase: "replaced", endTime: 1 })],
  ])("owes nothing for an address that %s", async (_, record) => {
    const stores = registrationStore([record])

    await stores.registrations.oweRenewal(MOVED)
    expect(await stores.sipaDeposits.get(MOVED)).toBeUndefined()
  })
})

describe("the rail a retired address spent", () => {
  const start = (sipaAddress: Address) => {
    const { phase, broadcast, retries, startTime, ...record } = recordAt({ sipaAddress })
    void [phase, broadcast, retries, startTime]
    return { type: "started", record, route: "invite" } as const
  }

  it("stays behind when the account starts another address", async () => {
    const stores = registrationStore([retired({ phase: "replaced", endTime: 1 })])

    const started = await stores.registrations.start(start(SIPA))
    expect(started).not.toHaveProperty("replaced")
    expect(await jobAt(stores, SIPA)).toMatchObject({ ...OWED, state: "queued" })
  })

  it("is not spent again by a broadcast of the retired address that lands late", async () => {
    const stores = registrationStore([
      retired({ broadcast: false, phase: "replaced", endTime: 1 }),
      recordAt({ sipaAddress: SIPA, broadcast: false, startTime: 9 }),
    ])

    await stores.registrations.broadcastSent(MOVED)
    expect(await stores.at(MOVED)).toMatchObject({ broadcast: true })
    expect(await stores.at(SIPA)).not.toHaveProperty("replaced")
  })
})
