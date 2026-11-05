import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import {
  readSandboxHoldings,
  tokenSipaRows,
  tokenSweepTip,
} from "../scripts/lib/sandboxHoldings.js"
import type { DeployedHolding } from "../scripts/lib/sandboxHoldings.js"

const MOCK = {
  kind: "yield",
  tag: "svdai",
  name: "Sandbox Vault",
  riskText: "Mock risk.",
  terms: "erc4626",
  conversion: "None",
  share: { mock: "svDAI" },
}
const ETH = {
  kind: "spot",
  tag: "eth",
  name: "ETH",
  riskText: "ETH risk.",
  conversion: "UniswapV3",
  token: `0x${"c0".repeat(20)}`,
  pair: { path: "500" },
}

const listFile = (list: unknown): string => {
  const path = join(mkdtempSync(join(tmpdir(), "sandbox-holdings-")), "holdings.json")
  writeFileSync(path, JSON.stringify(list))
  return path
}

describe("readSandboxHoldings", () => {
  it("reads the package's list: Sky over its sUSDS bridge, the mock, mainnet vaults, then spot tokens", () => {
    const holdings = readSandboxHoldings()
    expect(holdings.slice(0, 2)).toMatchObject([
      { kind: "yield", tag: "sky", conversion: "DaiUsds", share: { bridge: "susds" } },
      { kind: "yield", tag: "svdai", conversion: "None", share: { mock: "svDAI" } },
    ])
    const spots = holdings.filter((h) => h.kind === "spot")
    expect(spots.map((h) => [h.tag, h.pair.path])).toEqual([
      ["eth", "500"],
      ["wbtc", "3000"],
    ])
    expect(spots.every((h) => !("share" in h))).toBe(true)
  })

  it("reads a spot holding's symbol, and a yield holding on it", () => {
    const onEth = { ...MOCK, tag: "eth-vault", base: "eth" }
    const [eth, vault] = readSandboxHoldings(listFile([{ ...ETH, symbol: "ETH" }, onEth]))
    expect(eth).toMatchObject({ kind: "spot", symbol: "ETH" })
    expect(vault).toMatchObject({ kind: "yield", base: "eth" })
  })

  it("refuses an entry it cannot deploy and a tag listed twice", () => {
    const refused =
      (entry: object, base: object = MOCK) =>
      () =>
        readSandboxHoldings(listFile([{ ...base, ...entry }]))
    expect(refused({ kind: "vault" })).toThrow(/kind vault/)
    expect(refused({ tag: "Sv_DAI" })).toThrow(/not kebab-case/)
    expect(refused({ name: "" })).toThrow(/name is missing/)
    expect(refused({ conversion: "Curve" })).toThrow(/conversion Curve/)
    expect(refused({ terms: "aave" })).toThrow(/terms aave/)
    expect(refused({ share: { mock: "a", bridge: "b" } })).toThrow(/share must be/)
    expect(refused({ share: { address: "0x12" } })).toThrow(/share must be/)
    expect(refused({ symbol: "" }, ETH)).toThrow(/symbol is blank/)
    expect(refused({ token: "0x12" }, ETH)).toThrow(/token 0x12/)
    expect(refused({ pair: { path: "500", pairs: "x" } }, ETH)).toThrow(/pair must be/)
    expect(refused({ pair: { direct: 500 } }, ETH)).toThrow(/pair.direct 500/)
    expect(() => readSandboxHoldings(listFile([MOCK, MOCK]))).toThrow(/a tag twice/)
  })

  it("refuses a yield holding on a base that is no spot holding listed before it", () => {
    const onEth = { ...MOCK, tag: "eth-vault", base: "eth" }
    expect(() => readSandboxHoldings(listFile([onEth, ETH]))).toThrow(/base eth/)
    expect(() => readSandboxHoldings(listFile([MOCK, { ...onEth, base: "svdai" }]))).toThrow(
      /base svdai/,
    )
  })
})

describe("tokenSipaRows", () => {
  it("rows each spot holding's own bridge, not a yield holding's or one it rides", () => {
    const at = (key: string, token?: string): DeployedHolding => ({
      key,
      feature: { project: "position", bridges: {}, contracts: {}, variables: {} },
      ...(token ? { bridge: { key, token, portal: `${token}aa`, l2Token: "0x01" } } : {}),
    })
    expect(
      tokenSipaRows([at("vault-svdai", "0xs"), at("token-eth", "0xe"), at("token-dai")]),
    ).toEqual([{ token: "0xe", portal: "0xeaa" }])
  })
})

describe("tokenSweepTip", () => {
  const NOW = 1_800_000_000n
  // An 8-decimal token, and an 8-decimal feed answering $80,000.
  const client = {
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "decimals" ? 8 : [1n, 80_000n * 10n ** 8n, NOW, NOW, 1n],
    getBlock: async () => ({ timestamp: NOW }),
  } as never
  const token = "0x00000000000000000000000000000000000000b7"
  const feed = "0x00000000000000000000000000000000000000fe"

  it("tips the fee token's tip in value, in the row's token at its feed", async () => {
    // $0.25 at $80,000 a token is 312.5 base units of an 8-decimal token.
    expect(await tokenSweepTip(client, token, feed, 25n * 10n ** 16n)).toBe(312n)
  })

  it("counts a token without a feed as one USD", async () => {
    expect(await tokenSweepTip(client, token, undefined, 25n * 10n ** 16n)).toBe(25_000_000n)
  })
})
