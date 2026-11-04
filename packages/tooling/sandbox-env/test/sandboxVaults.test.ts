import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import { readSandboxVaults } from "../scripts/lib/sandboxVaults.js"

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
  it("reads the package's list: the mock, Sky over its sUSDS bridge, and two Morpho vaults on a fork", () => {
    expect(
      readSandboxVaults().map(({ tag, conversion, share }) => [tag, conversion, share]),
    ).toEqual([
      ["svdai", "None", { mock: "svDAI" }],
      ["sky", "DaiUsds", { bridge: "susds" }],
      ["gauntlet-dai", "None", { address: "0x500331c9fF24D9d11aee6B07734Aa72343EA74a5" }],
      [
        "steakhouse-prime-usdc",
        "Psm",
        { address: "0xbeef088055857739C12CD3765F20b7679Def0f51" },
      ],
    ])
  })

  it("refuses an entry it cannot deploy and a tag listed twice", () => {
    const refused = (entry: object) => () => readSandboxVaults(listFile([{ ...MOCK, ...entry }]))
    expect(refused({ tag: "Sv_DAI" })).toThrow(/not kebab-case/)
    expect(refused({ name: "" })).toThrow(/name is missing/)
    expect(refused({ conversion: "Curve" })).toThrow(/conversion Curve/)
    expect(refused({ share: { mock: "a", bridge: "b" } })).toThrow(/share must be/)
    expect(refused({ share: { address: "0x12" } })).toThrow(/share must be/)
    expect(() => readSandboxVaults(listFile([MOCK, MOCK]))).toThrow(/a tag twice/)
  })
})
