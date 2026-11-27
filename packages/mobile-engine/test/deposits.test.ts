import type { SipaDeposit } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { engineDeposit } from "../src/app/deposits"

const DAI = 10n ** 18n

const record = (over: Partial<SipaDeposit>) =>
  ({ sipaAddress: "0xABC", amount: "0", tokenSymbol: "DAI", ...over }) as SipaDeposit

describe("engineDeposit", () => {
  it("waits on a fresh address, and shows funds seen on L1 before a sweep as arriving", () => {
    expect(engineDeposit(record({ phase: "resolved" }))).toEqual({
      address: "0xabc",
      stage: "waiting",
    })
    expect(engineDeposit(record({ phase: "resolved", amount: "500" }))).toMatchObject({
      stage: "arriving",
      sent: "$500",
    })
  })

  it("credits the sent figure less the fee once the sweep names it", () => {
    const swept = { netAmount: (4995n * DAI) / 10n, fee: (5n * DAI) / 10n }
    expect(engineDeposit(record({ phase: "pendingClaim", ...swept }))).toMatchObject({
      stage: "arriving",
      sent: "$500",
      fee: "$0.50",
      credited: "$499.50",
    })
    expect(engineDeposit(record({ phase: "claimed", ...swept })).stage).toBe("added")
  })

  it("is stuck once the sweep cannot go on", () => {
    expect(engineDeposit(record({ phase: "recoverable", amount: "1" })).stage).toBe("stuck")
  })
})
