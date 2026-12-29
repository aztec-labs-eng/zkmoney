import { describe, expect, it } from "vitest"
import { baseUnits, parseCommand } from "../../scripts/holdings/args"

const TO = `0x${"0d".repeat(20)}`
const words = (line: string) => line.split(" ").filter(Boolean)

describe("the holdings command line", () => {
  it.each([
    ["list", { alias: "default", name: "list" }],
    ["moves --account b", { alias: "b", name: "moves" }],
    ["balance --holding fea-sky", { alias: "default", name: "balance", holding: "fea-sky" }],
    [
      "in --holding fea-sky --amount 10",
      { alias: "default", name: "in", holding: "fea-sky", amount: "10", wait: true },
    ],
    [
      "out --amount 0.5 --holding fea-sky --no-wait",
      { alias: "default", name: "out", holding: "fea-sky", amount: "0.5", wait: false },
    ],
    [
      "swap --from fea-a --into fea-b --amount 2 --no-wait",
      { alias: "default", name: "swap", from: "fea-a", into: "fea-b", amount: "2", wait: false },
    ],
    [
      `recover --id wdraw_1 --to ${TO}`,
      { alias: "default", name: "recover", id: "wdraw_1", to: TO },
    ],
    ["account create", { alias: "default", name: "account create", replace: false }],
    ["account create --replace", { alias: "default", name: "account create", replace: true }],
    ["account fund --amount 100", { alias: "default", name: "account fund", amount: "100" }],
    [
      "account fund --amount 0.5 --bridge weth",
      { alias: "default", name: "account fund", amount: "0.5", bridge: "weth" },
    ],
    ["account balance", { alias: "default", name: "account balance" }],
    [
      "account balance --bridge weth --account b",
      { alias: "b", name: "account balance", bridge: "weth" },
    ],
  ])("parses `%s`", (line, command) => {
    expect(parseCommand(words(line))).toEqual(command)
  })

  it.each([
    "",
    "stake --holding fea-sky --amount 1",
    "in --holding fea-sky",
    "in --holding fea-sky --amount 1e18",
    "swap --from fea-a --amount 1",
    "swap --into fea-b --amount 1",
    "recover",
    "recover --id wdraw_1 --to 0x1234",
    "list --verbose",
    "list --account ../other",
    "account fund --amount 1 --bridge brg-weth-sandbox",
    "account balance --bridge=",
  ])("refuses `%s`", (line) => {
    expect(() => parseCommand(words(line))).toThrow(
      expect.objectContaining({ code: "config.invalid" }),
    )
  })

  it("scales a typed amount by the token's decimals", () => {
    expect(baseUnits("1.5", { symbol: "DAI", decimals: 18 })).toBe(1_500_000_000_000_000_000n)
    expect(baseUnits("0.000001", { symbol: "USDC", decimals: 6 })).toBe(1n)
  })

  it("takes zeros past the token's last decimal", () => {
    expect(baseUnits("0.0000010", { symbol: "USDC", decimals: 6 })).toBe(1n)
  })

  it.each(["0", "0.0000001"])("refuses %s of a six decimal token", (typed) => {
    expect(() => baseUnits(typed, { symbol: "USDC", decimals: 6 })).toThrow(
      expect.objectContaining({ code: "config.invalid" }),
    )
  })
})
