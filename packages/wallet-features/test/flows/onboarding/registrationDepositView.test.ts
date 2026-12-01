// @vitest-environment node
// What the registration deposit's detail offers, over the record and what reached the address.
import { describe, expect, it } from "vitest"
import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import type { PendingRegistrationRecord, RegistrationStage } from "@obsidion/front-core/headless"
import {
  selectRegistrationAddressWithheld,
  selectRegistrationDeposit,
} from "../../../src/flows/onboarding/registrationDepositView"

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

const record = pendingRecord({ broadcast: false })
const nothing = { depositAdmitted: false, refunded: false, seen: 0n }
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
    [
      "a backup",
      { backup: { pubkey: { qx: "0x01", qy: "0x02" }, credentialId: "0x03", envelope: "0x04" } },
    ],
    ["a sign-up passkey that stores nothing", { nonDiscoverable: true }],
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
      expect(selectRegistrationAddressWithheld(held)).toBe(true)
      const landed = pendingRecord({ broadcast: true, ...over })
      expect(selectRegistrationAddressWithheld(landed)).toBe(false)
      expect(selectRegistrationDeposit(landed, null, "reserved", nothing).fundingOpen).toBe(true)
    },
  )

  it("a withheld address offers neither the pay block nor a copy, even for a short deposit", () => {
    const pay = { total: short }
    const reads = { ...nothing, seen: 1n, pay }
    for (const over of [
      { nonDiscoverable: true },
      { backup: { pubkey: { qx: "0x01", qy: "0x02" }, credentialId: "0x03", envelope: "0x04" } },
    ] satisfies Partial<PendingRegistrationRecord>[]) {
      const held = selectRegistrationDeposit(
        pendingRecord({ broadcast: false, ...over }),
        null,
        "reserved",
        reads,
      )
      expect(held.pay).toBeUndefined()
      expect(held.addressOffered).toBe(false)
      const landed = selectRegistrationDeposit(
        pendingRecord({ broadcast: true, ...over }),
        null,
        "reserved",
        reads,
      )
      expect(landed.pay).toBe(pay)
      expect(landed.addressOffered).toBe(false)
    }
  })

  it("an address whose passkeys any authenticator returns is offered before its broadcast", () => {
    expect(selectRegistrationAddressWithheld(record)).toBe(false)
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
    const refunded = { depositAdmitted: false, refunded: true, seen: 0n }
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
    const admitted = { depositAdmitted: true, refunded: false, seen: 0n }
    expect(selectRegistrationDeposit(record, null, "reserved", admitted)).toMatchObject({
      needsRefund: false,
      fundingOpen: false,
    })
  })
})
