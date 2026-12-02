// @vitest-environment node
// What the registration deposit's detail shows, over the record and what reached the address.
import { describe, expect, it } from "vitest"
import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import type { PendingRegistrationRecord, RegistrationStage } from "@obsidion/front-core/headless"
import { selectRegistrationDeposit } from "../../../src/flows/onboarding/registrationDepositView"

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
  it.each<[RegistrationStage, boolean]>([
    // stage, publishing
    ["reserved", false],
    ["funding", false],
    ["received", true],
    ["sweeping", true],
    ["registered", false],
  ])("at %s", (stage, publishing) => {
    expect(selectRegistrationDeposit(record, null, stage, nothing)).toEqual({
      needsRefund: false,
      publishing,
    })
  })

  it("waits on the stage", () => {
    expect(selectRegistrationDeposit(record, null, undefined, nothing)).toEqual({
      needsRefund: false,
      publishing: false,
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

  it("offers the refund for a reached deposit its fee cannot sweep", () => {
    const refunded = { ...nothing, refunded: true }
    expect(selectRegistrationDeposit(record, null, "reserved", refunded, short)).toEqual({
      needsRefund: true,
      publishing: false,
    })
    expect(selectRegistrationDeposit(record, null, "received", refunded, short).publishing).toBe(
      false,
    )
    expect(selectRegistrationDeposit(record, null, "reserved", nothing, short).needsRefund).toBe(
      false,
    )
  })
})
