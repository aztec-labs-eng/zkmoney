// @vitest-environment node
// What the registration deposit's detail offers, over the record and what reached the address.
import { describe, expect, it } from "vitest"
import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import type {
  BroadcastState,
  PendingRegistrationRecord,
  RegistrationStage,
} from "@obsidion/front-core/headless"
import { selectRegistrationDeposit } from "../../../src/flows/onboarding/registrationDepositView"
import { selectRegistrationAddressWithheld } from "../../../src/registration/registrationAddress"

const RANDOM = REGISTRATION_SCHEDULE_DEFAULTS.earned_tag

const pendingRecord = (
  over: Partial<PendingRegistrationRecord> = {},
): PendingRegistrationRecord => ({
  account: "0x00000000000000000000000000000000000000f1",
  tag: "taga",
  nameHash: `0x${"11".repeat(32)}`,
  l2Address: `0x${"22".repeat(32)}`,
  r1Key: { qx: `0x${"a1".repeat(32)}`, qy: `0x${"a2".repeat(32)}` },
  credentialId: "Y3JlZC1pZC0wMDE",
  l1ChainId: 11155111,
  sipaAddress: "0x00000000000000000000000000000000000000c3",
  fee: String(RANDOM.fee),
  beneficiary: "0x00000000000000000000000000000000000000b5",
  depositToken: "0x00000000000000000000000000000000000000d4",
  broadcast: true,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: 0,
  ...over,
})

/** The address's record on the deposit rail, holding its broadcast job at `state`. */
const rail = (state: BroadcastState) => ({
  broadcast: {
    kind: "registration" as const,
    source: {
      type: "registration" as const,
      account: "0x00000000000000000000000000000000000000f1",
    },
    state,
    createdAt: 0,
    failures: 0,
  },
})
const BACKUP = {
  backup: { pubkey: { qx: "0x01", qy: "0x02" }, credentialId: "0x03", envelope: "0x04" },
} satisfies Partial<PendingRegistrationRecord>
const NON_DISCOVERABLE = { nonDiscoverable: true } satisfies Partial<PendingRegistrationRecord>
const NON_DISCOVERABLE_BACKUP = {
  backup: { ...BACKUP.backup, nonDiscoverable: true },
} satisfies Partial<PendingRegistrationRecord>

const record = pendingRecord({ broadcast: false })
const nothing = {
  depositAdmitted: false,
  refunded: false,
  seen: 0n,
  deposit: undefined,
  loaded: true,
}
const short = BigInt(RANDOM.fee) + 1n

describe("the deposit detail", () => {
  it.each<[RegistrationStage, boolean, boolean]>([
    // stage, publishing, funding open
    ["reserved", false, true],
    ["funding", false, false],
    ["received", true, false],
    ["sweeping", true, false],
    ["registered", false, false],
  ])("at %s", (stage, publishing, fundingOpen) => {
    expect(selectRegistrationDeposit(record, null, stage, nothing)).toEqual({
      needsRefund: false,
      publishing,
      fundingOpen,
      addressOffered: !fundingOpen,
    })
  })

  it.each<[string, Partial<PendingRegistrationRecord>]>([
    ["a backup that stores nothing", NON_DISCOVERABLE_BACKUP],
    ["a sign-up passkey that stores nothing", NON_DISCOVERABLE],
  ])(
    "holding %s, the address waits on its broadcast: publishing, never the pay block",
    (_, over) => {
      const held = pendingRecord({ broadcast: false, ...over })
      expect(selectRegistrationDeposit(held, null, "reserved", nothing)).toEqual({
        needsRefund: false,
        publishing: true,
        fundingOpen: false,
        addressOffered: false,
      })
      expect(selectRegistrationAddressWithheld(held, undefined, true)).toBe(true)
      const sent = pendingRecord({ broadcast: true, ...over })
      const landed = { ...nothing, deposit: rail("landed") }
      expect(selectRegistrationAddressWithheld(sent, landed.deposit, true)).toBe(false)
      expect(selectRegistrationDeposit(sent, null, "reserved", landed).fundingOpen).toBe(true)
    },
  )

  it.each<[string, Partial<PendingRegistrationRecord>]>([
    ["a backup that stores nothing", NON_DISCOVERABLE_BACKUP],
    ["a sign-up passkey that stores nothing", NON_DISCOVERABLE],
  ])("holding %s, a broadcast sent but not landed keeps the address withheld", (_, over) => {
    const sent = pendingRecord({ broadcast: true, ...over })
    for (const state of ["queued", "proving", "sent"] satisfies BroadcastState[]) {
      const deposit = rail(state)
      expect(selectRegistrationAddressWithheld(sent, deposit, true)).toBe(true)
      expect(selectRegistrationDeposit(sent, null, "reserved", { ...nothing, deposit })).toEqual({
        needsRefund: false,
        publishing: true,
        fundingOpen: false,
        addressOffered: false,
      })
    }
  })

  it("a withheld address offers neither the pay block nor a copy, even for a short deposit", () => {
    const pay = { total: short }
    const reads = { ...nothing, seen: 1n, pay }
    for (const over of [NON_DISCOVERABLE, NON_DISCOVERABLE_BACKUP]) {
      const sent = pendingRecord({ broadcast: true, ...over })
      const held = selectRegistrationDeposit(sent, null, "reserved", {
        ...reads,
        deposit: rail("sent"),
      })
      expect(held.pay).toBeUndefined()
      expect(held.addressOffered).toBe(false)
      const landed = selectRegistrationDeposit(sent, null, "reserved", {
        ...reads,
        deposit: rail("landed"),
      })
      expect(landed.pay).toBe(pay)
      expect(landed.addressOffered).toBe(false)
    }
  })

  it("an address whose passkeys any authenticator returns is offered before its broadcast", () => {
    expect(selectRegistrationAddressWithheld(record, undefined, true)).toBe(false)
  })

  it("a discoverable sign-up with a discoverable backup offers its address while the job is queued", () => {
    const sent = pendingRecord({ broadcast: true, ...BACKUP })
    const deposit = rail("queued")
    expect(selectRegistrationAddressWithheld(sent, deposit, true)).toBe(false)
    expect(
      selectRegistrationDeposit(sent, null, "reserved", { ...nothing, deposit }),
    ).toMatchObject({
      publishing: false,
      fundingOpen: true,
    })
  })

  it("an address an older build published, with no broadcast job, is offered", () => {
    for (const over of [NON_DISCOVERABLE_BACKUP, NON_DISCOVERABLE]) {
      const published = pendingRecord({ broadcast: true, ...over })
      expect(selectRegistrationAddressWithheld(published, undefined, true)).toBe(false)
      expect(selectRegistrationAddressWithheld(published, {}, true)).toBe(false)
      expect(selectRegistrationDeposit(published, null, "reserved", nothing)).toMatchObject({
        fundingOpen: true,
        publishing: false,
      })
      const unsent = pendingRecord({ broadcast: false, ...over })
      expect(selectRegistrationAddressWithheld(unsent, undefined, true)).toBe(true)
    }
  })

  it("a broadcast that landed once keeps the address offered when the address is paid again", () => {
    for (const over of [NON_DISCOVERABLE, NON_DISCOVERABLE_BACKUP]) {
      const sent = pendingRecord({ broadcast: true, ...over })
      const republished = { broadcast: { ...rail("queued").broadcast, republishSince: 7 } }
      expect(selectRegistrationAddressWithheld(sent, republished, true)).toBe(false)
    }
  })

  it("withholds the address of a passkey that stores nothing until the deposits have loaded", () => {
    for (const over of [NON_DISCOVERABLE, NON_DISCOVERABLE_BACKUP]) {
      const sent = pendingRecord({ broadcast: true, ...over })
      expect(selectRegistrationAddressWithheld(sent, undefined, false)).toBe(true)
      expect(
        selectRegistrationDeposit(sent, null, "reserved", { ...nothing, loaded: false }),
      ).toMatchObject({ fundingOpen: false, addressOffered: false })
      expect(selectRegistrationAddressWithheld(sent, undefined, true)).toBe(false)
    }
    expect(selectRegistrationAddressWithheld(pendingRecord(BACKUP), undefined, false)).toBe(false)
  })

  it("an address whose predecessor spent the rail is never broadcast, so it waits on nothing", () => {
    const spent = pendingRecord({
      broadcast: false,
      ...NON_DISCOVERABLE_BACKUP,
      replaced: { sipaAddress: record.sipaAddress, refunded: false, broadcastSpent: true },
    })
    expect(selectRegistrationAddressWithheld(spent, undefined, true)).toBe(false)
  })

  it("waits on the stage", () => {
    expect(selectRegistrationDeposit(record, null, undefined, nothing)).toEqual({
      needsRefund: false,
      publishing: false,
      fundingOpen: false,
      addressOffered: true,
    })
  })

  it("publishes nothing for an address already published, swept or closed", () => {
    for (const over of [
      { broadcast: true },
      { sweptAt: 1 },
      { phase: "failed_terminal" },
      { replaced: { sipaAddress: record.sipaAddress, refunded: false, broadcastSpent: true } },
    ] satisfies Partial<PendingRegistrationRecord>[])
      expect(
        selectRegistrationDeposit(
          pendingRecord({ broadcast: false, ...over }),
          null,
          "received",
          nothing,
        ).publishing,
      ).toBe(false)
  })

  it("offers the refund, not the pay block, for a reached deposit its fee cannot sweep", () => {
    const refunded = { ...nothing, refunded: true }
    expect(selectRegistrationDeposit(record, null, "reserved", refunded, short)).toEqual({
      needsRefund: true,
      publishing: false,
      fundingOpen: false,
      addressOffered: true,
    })
    expect(selectRegistrationDeposit(record, null, "received", refunded, short).publishing).toBe(
      false,
    )
    expect(selectRegistrationDeposit(record, null, "reserved", nothing, short).needsRefund).toBe(
      false,
    )
  })

  it("closes the pay block once the deposit is admitted", () => {
    const admitted = { ...nothing, depositAdmitted: true }
    expect(selectRegistrationDeposit(record, null, "reserved", admitted)).toMatchObject({
      needsRefund: false,
      fundingOpen: false,
    })
  })
})
