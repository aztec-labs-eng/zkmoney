import type { SipaDeposit } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { SIPA_POOL_MAX_AGE_MS } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { engineDeposit, shownUnfunded } from "../src/app/deposits"

const DAI = 10n ** 18n

const record = (over: Partial<SipaDeposit>) =>
  ({ sipaAddress: "0xABC", amount: "0", tokenSymbol: "DAI", ...over } as SipaDeposit)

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
    const swept = { netAmount: String((4995n * DAI) / 10n), fee: String((5n * DAI) / 10n) }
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

describe("shownUnfunded", () => {
  const ME = "0xAcc"
  const now = SIPA_POOL_MAX_AGE_MS + 1_000
  const shown = (sipaAddress: `0x${string}`, at: number, over: Partial<SipaDeposit> = {}) =>
    record({
      sipaAddress,
      phase: "broadcast",
      recipientL2Address: "0xacc",
      startTime: at,
      broadcast: { kind: "deposit", shownAt: at } as SipaDeposit["broadcast"],
      ...over,
    })

  it("shows the last address the account saw again until funds reach it", () => {
    const records = [shown("0xold", 1_000_000), shown("0xnew", 2_000_000)]
    expect(shownUnfunded(records, ME, now)).toBe("0xnew")
    expect(shownUnfunded([...records.slice(0, 1), { ...records[1]!, amount: "5" }], ME, now)).toBe(
      "0xold",
    )
  })

  it("passes over pooled, other accounts' and expired addresses", () => {
    expect(
      shownUnfunded(
        [
          shown("0xpool", 2_000, { broadcast: { kind: "pool" } as SipaDeposit["broadcast"] }),
          shown("0xother", 2_000, { recipientL2Address: "0xb0b" }),
          shown("0xexpired", 500),
        ],
        ME,
        now,
      ),
    ).toBeUndefined()
  })
})
