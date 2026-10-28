import { describe, expect, it } from "vitest"
import type { SIPADepositRecord } from "@obsidion/front-core"
import { potDepositRowAmount, potTxLine, rowPotLink } from "../../../../src/ui/screens/activityView"

const E18 = 10n ** 18n

const base: SIPADepositRecord = {
  sipaAddress: "0x000000000000000000000000000000000000beef",
  recipientL2Address: `0x${"ab".repeat(32)}`,
  messageSecret: "0x01",
  recipientHash: "0x02",
  recoveryAddress: "",
  l1ChainId: 31337,
  amount: "25",
  tokenSymbol: "USD",
  phase: "claimed",
  startTime: 1,
  intent: "pot",
  potFragment: "frag",
  potMember: 1,
}

describe("pot rows", () => {
  it("shows an add to a pot as the gross sent, unsigned", () => {
    expect(potDepositRowAmount({ ...base, amount: (40n * E18).toString() })).not.toMatch(/^[+-]/)
  })

  it("names what a transfer did for its pot", () => {
    expect(potTxLine({ role: "add" })).toBe("Added to pot")
    expect(potTxLine({ role: "refund" })).toBe("Pot refund")
    expect(potTxLine({ role: "unknown" })).toBe("From pot")
  })

  it("opens the pot from a settled row only; a pending one opens its detail", () => {
    const pot = { name: "Ski trip", fragment: "frag" }
    expect(rowPotLink({ status: "success", pot })).toBe("frag")
    expect(rowPotLink({ status: "pending", pot })).toBeUndefined()
  })
})
