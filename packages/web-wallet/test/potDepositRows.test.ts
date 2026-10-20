import { describe, expect, it } from "vitest"
import type { SIPADepositRecord } from "@obsidion/front-core"
import { sipaDepositIntentRow } from "../src/ui/screens/activityView"

const base: SIPADepositRecord = {
  sipaAddress: "0x000000000000000000000000000000000000beef",
  recipientL2Address: `0x${"ab".repeat(32)}`,
  messageSecret: "0x01",
  recipientHash: "0x02",
  recoveryAddress: "",
  l1ChainId: 31337,
  amount: "25",
  tokenSymbol: "USD",
  phase: "resolved",
  startTime: 1,
}

describe("sipaDepositIntentRow — a pot's deposit address", () => {
  it("files a deposit handed out for a pot under the pot, carrying its link and name", () => {
    const pot = { ...base, intent: "pot" as const, potFragment: "frag" }
    expect(sipaDepositIntentRow(pot, undefined, false, "Ski trip")).toEqual({
      intent: "pot",
      fragment: "frag",
      name: "Ski trip",
      record: expect.anything(),
    })
    expect(sipaDepositIntentRow(pot, undefined)).toMatchObject({ name: "Pot" })
  })

  it("keeps a registration ahead of the pot intent, and a plain deposit plain", () => {
    expect(
      sipaDepositIntentRow({ ...base, intent: "pot", potFragment: "frag" }, "alice").intent,
    ).toBe("registration")
    expect(sipaDepositIntentRow(base, undefined).intent).toBe("deposit")
    // A pot record with no link to open falls back to a plain deposit row.
    expect(sipaDepositIntentRow({ ...base, intent: "pot" }, undefined).intent).toBe("deposit")
  })
})
