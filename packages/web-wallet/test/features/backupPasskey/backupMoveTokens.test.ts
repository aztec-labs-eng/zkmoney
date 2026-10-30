// @vitest-environment node
import { describe, expect, it, vi } from "vitest"

const DAI = 10n ** 18n
const MAIN = { l2Token: "0xmain", portal: "0xmainportal" }
const SAVINGS = { l2Token: "0xsavings", portal: "0xsavingsportal" }
const caps: Record<string, bigint> = { "0xmainportal": 2n * DAI, "0xsavingsportal": 7n * DAI }
let savings: typeof SAVINGS | undefined

vi.mock("../../../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../../../src/config/oxideTuple", () => ({
  getFeeTokenBridgeTuple: async () => MAIN,
  l1PublicClient: () => ({}),
  requireTupleField: (tuple: Record<string, string>, field: string) => tuple[field],
}))
vi.mock("../../../src/features/savings/savingsGateway", () => ({
  getSavingsTuple: async () => savings,
}))
vi.mock("../../../src/features/token/oxideToken", () => ({
  txAmountCap: async (_client: unknown, portal: string) => caps[portal],
}))

const { backupMoveTokens, moveCap } = await import(
  "../../../src/features/backupPasskey/backupMoveTokens"
)

describe("backupMoveTokens", () => {
  it("moves Main Account's token, then Savings' shares, each under its own portal's cap", async () => {
    savings = SAVINGS
    const tokens = await backupMoveTokens()
    expect(tokens).toEqual([
      { token: "0xmain", cap: 2n * DAI },
      { token: "0xsavings", cap: 7n * DAI },
    ])
    expect(moveCap(tokens, "0xSAVINGS")).toBe(7n * DAI)
  })

  it("moves Main Account's token alone where the deployment has no Savings", async () => {
    savings = undefined
    const tokens = await backupMoveTokens()
    expect(tokens).toEqual([{ token: "0xmain", cap: 2n * DAI }])
    expect(() => moveCap(tokens, "0xsavings")).toThrow("does not move the token")
  })
})
