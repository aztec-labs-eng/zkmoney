import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import { readSandboxVaults, tokenSipaRows, tokenSweepTip } from "../scripts/lib/sandboxVaults.js"
import type { VaultPosition } from "../scripts/lib/sandboxVaults.js"

const MOCK = {
  tag: "svdai",
  name: "Sandbox Vault",
  riskText: "Mock risk.",
  conversion: "None",
  share: { mock: "svDAI" },
}

const listFile = (list: unknown): string => {
  const path = join(mkdtempSync(join(tmpdir(), "sandbox-vaults-")), "vaults.json")
  writeFileSync(path, JSON.stringify(list))
  return path
}

describe("readSandboxVaults", () => {
  it("reads the package's list: Sky over its sUSDS bridge, the mock, then mainnet vaults for a fork", () => {
    const vaults = readSandboxVaults()
    expect(
      vaults.slice(0, 2).map(({ tag, conversion, share }) => [tag, conversion, share]),
    ).toEqual([
      ["sky", "DaiUsds", { bridge: "susds" }],
      ["svdai", "None", { mock: "svDAI" }],
    ])
    expect(vaults.slice(2).every(({ share }) => "address" in share)).toBe(true)
  })

  it("reads a row's presented symbol", () => {
    expect(readSandboxVaults(listFile([{ ...MOCK, symbol: "DAI" }]))[0]?.symbol).toBe("DAI")
  })

  it("refuses an entry it cannot deploy and a tag listed twice", () => {
    const refused = (entry: object) => () => readSandboxVaults(listFile([{ ...MOCK, ...entry }]))
    expect(refused({ tag: "Sv_DAI" })).toThrow(/not kebab-case/)
    expect(refused({ name: "" })).toThrow(/name is missing/)
    expect(refused({ symbol: "" })).toThrow(/symbol is blank/)
    expect(refused({ pairs: 500 })).toThrow(/pairs 500/)
    expect(refused({ conversion: "Curve" })).toThrow(/conversion Curve/)
    expect(refused({ share: { mock: "a", bridge: "b" } })).toThrow(/share must be/)
    expect(refused({ share: { address: "0x12" } })).toThrow(/share must be/)
    expect(() => readSandboxVaults(listFile([MOCK, MOCK]))).toThrow(/a tag twice/)
  })
})

describe("tokenSipaRows", () => {
  it("rows each token position's own bridge, not a vault's or one it rides", () => {
    const at = (key: string, token?: string): VaultPosition => ({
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
