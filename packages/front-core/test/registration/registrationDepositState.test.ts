// @vitest-environment node
// What the registration deposit's detail offers, over the record and what reached the address.
import { describe, expect, it } from "vitest"
import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import { registrationDepositState } from "../../src/core/registration/registrationDepositState"
import type { RegistrationStage } from "../../src/core/services/registration/registrationStage"
import type { PendingRegistrationRecord } from "../../src/engine/registration/registrationRecord"
import { pendingRegistration } from "../__test-helpers__/registrationFixtures"

const RANDOM = REGISTRATION_SCHEDULE_DEFAULTS.earned_tag
/** A registration that commits to the earned fee. */
const pendingRecord = (over: Partial<PendingRegistrationRecord> = {}) =>
  pendingRegistration({ fee: String(RANDOM.fee), ...over })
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
    expect(registrationDepositState(record, null, stage, nothing)).toEqual({
      needsRefund: false,
      publishing,
      fundingOpen,
    })
  })

  it("waits on the stage", () => {
    expect(registrationDepositState(record, null, undefined, nothing)).toEqual({
      needsRefund: false,
      publishing: false,
      fundingOpen: false,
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
        registrationDepositState(
          pendingRecord({ broadcast: false, ...over }),
          null,
          "received",
          nothing,
        ).publishing,
      ).toBe(false)
  })

  it("offers the refund, not the pay block, for a reached deposit its fee cannot sweep", () => {
    const refunded = { depositAdmitted: false, refunded: true, seen: 0n }
    expect(registrationDepositState(record, null, "reserved", refunded, short)).toEqual({
      needsRefund: true,
      publishing: false,
      fundingOpen: false,
    })
    expect(registrationDepositState(record, null, "received", refunded, short).publishing).toBe(
      false,
    )
    expect(registrationDepositState(record, null, "reserved", nothing, short).needsRefund).toBe(
      false,
    )
  })

  it("closes the pay block once the deposit is admitted", () => {
    const admitted = { depositAdmitted: true, refunded: false, seen: 0n }
    expect(registrationDepositState(record, null, "reserved", admitted)).toMatchObject({
      needsRefund: false,
      fundingOpen: false,
    })
  })
})
