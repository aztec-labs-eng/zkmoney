import { describe, expect, it } from "vitest"
import type { SIPADepositRecord, WithdrawalRecord } from "@obsidion/front-core"
import {
  isSettledRegistrationReturn,
  pendingRegistrationReturn,
  registrationReturn,
  registrationReturnSubline,
} from "../src/features/paylink/registrationReturn"

const SIPA = "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC"
const exit = (over: Partial<WithdrawalRecord> = {}): WithdrawalRecord =>
  ({
    localId: "w1",
    recipient: SIPA,
    recipientProvenance: "saved-recipient",
    intent: "registration",
    source: "paylink",
    amount: "1.8",
    tokenSymbol: "DAI",
    phase: "done",
    startTime: 10,
    ...over,
  } as WithdrawalRecord)
const deposit = (over: Partial<SIPADepositRecord> = {}): SIPADepositRecord =>
  ({ sipaAddress: SIPA, phase: "broadcast", intent: "registration", ...over } as SIPADepositRecord)

describe("registrationReturn", () => {
  it("follows the exit to Ethereum, then the sweep, then the return deposit", () => {
    expect(registrationReturn(exit({ phase: "submitting" }), undefined).stage).toBe("releasing")
    expect(registrationReturn(exit({ phase: "finalizing_l1" }), deposit()).stage).toBe("releasing")
    expect(registrationReturn(exit(), undefined).stage).toBe("registering")
    expect(registrationReturn(exit(), deposit()).stage).toBe("registering")
    expect(registrationReturn(exit(), deposit({ phase: "sweeping" })).stage).toBe("registering")
    expect(
      registrationReturn(exit(), deposit({ phase: "sweeping", sweepTxHash: "0x1" })).stage,
    ).toBe("returning")
    expect(registrationReturn(exit(), deposit({ phase: "pendingClaim" })).stage).toBe("returning")
    expect(registrationReturn(exit(), deposit({ phase: "claimed" })).stage).toBe("returned")
  })

  it("reports a failed or recoverable leg as failed", () => {
    expect(registrationReturn(exit({ phase: "failed" }), undefined).stage).toBe("failed")
    expect(registrationReturn(exit({ phase: "recoverable" }), deposit()).stage).toBe("failed")
    expect(registrationReturn(exit(), deposit({ phase: "recoverable" })).stage).toBe("failed")
    expect(registrationReturn(exit(), deposit({ phase: "failed" })).stage).toBe("failed")
  })

  it("reports a recovery on either leg as recovered, whatever the sweep left behind", () => {
    // A recovered exit never funded the SIPA, so the deposit record's state cannot revive it.
    expect(registrationReturn(exit({ phase: "recovered" }), undefined).stage).toBe("recovered")
    expect(
      registrationReturn(exit({ phase: "recovered" }), deposit({ phase: "sweeping" })).stage,
    ).toBe("recovered")
    // A recovered deposit moved the funds off the SIPA; a stale sweep hash does not make it return.
    expect(registrationReturn(exit(), deposit({ phase: "recovered" })).stage).toBe("recovered")
    expect(
      registrationReturn(exit(), deposit({ phase: "recovered", sweepTxHash: "0x1" })).stage,
    ).toBe("recovered")
    expect(isSettledRegistrationReturn("recovered")).toBe(true)
    expect(isSettledRegistrationReturn("returning")).toBe(false)
  })

  it("words the legs still under way and nothing else", () => {
    expect(registrationReturnSubline("releasing")).toBe("Releasing on Ethereum")
    expect(registrationReturnSubline("registering")).toBe("Registering your tag")
    expect(registrationReturnSubline("returning")).toBe("Returning to your wallet")
    expect(registrationReturnSubline("returned")).toBeUndefined()
    expect(registrationReturnSubline("failed")).toBeUndefined()
    expect(registrationReturnSubline("recovered")).toBeUndefined()
  })

  it("names the newest round trip still under way, and none once the payment is back", () => {
    const older = exit({ localId: "old", startTime: 1 })
    const newer = exit({ localId: "new", startTime: 5, recipient: `0x${"dd".repeat(20)}` })
    const plain = exit({ localId: "plain", intent: undefined, phase: "l2_mined" })
    const deposits: Record<string, SIPADepositRecord> = {
      [SIPA.toLowerCase()]: deposit({ phase: "claimed" }),
    }
    const lookup = (sipa: string) => deposits[sipa.toLowerCase()]
    expect(pendingRegistrationReturn([older, plain], lookup)).toBeNull()
    expect(pendingRegistrationReturn([older, newer, plain], lookup)).toMatchObject({
      stage: "registering",
      withdrawal: { localId: "new" },
    })
    expect(pendingRegistrationReturn([exit({ phase: "failed" })], lookup)).toBeNull()
  })

  it("never keeps a completed recovery as a payment on its way", () => {
    const recoveredDeposit = (sipa: string) =>
      sipa.toLowerCase() === SIPA.toLowerCase()
        ? deposit({ phase: "recovered", sweepTxHash: "0x1", recoveryTxHash: "0x2" })
        : undefined
    expect(pendingRegistrationReturn([exit()], recoveredDeposit)).toBeNull()
    expect(pendingRegistrationReturn([exit({ phase: "recovered" })], () => deposit())).toBeNull()
    expect(
      pendingRegistrationReturn([exit({ phase: "recovered" })], () =>
        deposit({ phase: "sweeping" }),
      ),
    ).toBeNull()
  })
})
