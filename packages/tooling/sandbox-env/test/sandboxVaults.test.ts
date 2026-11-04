import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import { deployVaultPositions, readSandboxVaults } from "../scripts/lib/sandboxVaults.js"
import type { SandboxVault } from "../scripts/lib/sandboxVaults.js"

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
  it("reads the package's list: the mock, Sky over its sUSDS bridge, then mainnet vaults for a fork", () => {
    const vaults = readSandboxVaults()
    expect(
      vaults.slice(0, 2).map(({ tag, conversion, share }) => [tag, conversion, share]),
    ).toEqual([
      ["svdai", "None", { mock: "svDAI" }],
      ["sky", "DaiUsds", { bridge: "susds" }],
    ])
    expect(vaults.slice(2).every(({ share }) => "address" in share)).toBe(true)
  })

  it("keeps an entry's variables", () => {
    const variables = { curvePool: "0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7" }
    expect(readSandboxVaults(listFile([{ ...MOCK, variables }]))[0]!.variables).toEqual(variables)
  })

  it("refuses an entry it cannot deploy and a tag listed twice", () => {
    const refused = (entry: object) => () => readSandboxVaults(listFile([{ ...MOCK, ...entry }]))
    expect(refused({ tag: "Sv_DAI" })).toThrow(/not kebab-case/)
    expect(refused({ name: "" })).toThrow(/name is missing/)
    expect(refused({ conversion: "Teleport" })).toThrow(/conversion Teleport/)
    expect(refused({ share: { mock: "a", bridge: "b" } })).toThrow(/share must be/)
    expect(refused({ share: { address: "0x12" } })).toThrow(/share must be/)
    expect(refused({ variables: { conversion: "Psm" } })).toThrow(/variables must/)
    expect(refused({ variables: { curvePool: 3 } })).toThrow(/variables must/)
    expect(refused({ variables: null })).toThrow(/variables must/)
    expect(() => readSandboxVaults(listFile([MOCK, MOCK]))).toThrow(/a tag twice/)
  })
})

describe("deployVaultPositions", () => {
  it("puts an entry's variables on its feature, beside its conversion", async () => {
    const vault: SandboxVault = {
      ...MOCK,
      conversion: "DaiUsds",
      share: { bridge: "susds" },
      variables: { curvePool: "0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7" },
    }
    const [position] = await deployVaultPositions({
      client: {} as never,
      owner: {} as never,
      main: { key: "dai", token: "0x6B175474E89094C44Da98b954EedeAC495271d0F" },
      bridgeKeys: ["susds"],
      vaults: [vault],
      deployPortal: () => Promise.reject(new Error("a bridge share deploys no portal")),
    })
    expect(position!.feature.variables).toEqual({
      curvePool: "0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7",
      conversion: "DaiUsds",
    })
  })
})
