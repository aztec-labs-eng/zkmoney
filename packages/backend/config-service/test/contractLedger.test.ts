import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import { readContractLedger } from "../src/contractLedger.ts"

const field = (digit: string) => `0x${digit.repeat(64)}`
const l1 = (digit: string) => `0x${digit.repeat(40)}`

function ledger(slot: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "ledger-test-"))
  const path = join(dir, "deployed-contracts.json")
  writeFileSync(path, JSON.stringify({ "0.0.3": slot }, null, 2))
  return path
}

describe("readContractLedger", () => {
  it("reads the network's address, artifact hash and class id", () => {
    const path = ledger({
      adminAccount: {
        address: { testnet: field("2"), mainnet: field("9"), sandbox: "" },
        artifactHashByNetwork: { testnet: field("4") },
        classIdByNetwork: { testnet: field("5") },
      },
      l1Addresses: { testnet: { portal: l1("1") }, mainnet: { portal: l1("8") } },
    })
    expect(readContractLedger(path, "0.0.3", "testnet")).toEqual({
      adminAccount: { address: field("2"), artifactHash: field("4"), classId: field("5") },
      portal: { address: l1("1") },
    })
  })

  it("honors a legacy flat artifact hash but never another network's class id", () => {
    const path = ledger({
      sponsorFPC: {
        address: { testnet: field("2") },
        artifactHash: field("4"),
        classIdByNetwork: { mainnet: field("7") },
      },
    })
    const facts = readContractLedger(path, "0.0.3", "testnet")
    expect(facts.sponsorFPC).toEqual({ address: field("2"), artifactHash: field("4") })
    expect(facts.sponsorFPC.classId).toBeUndefined()
  })

  it("refuses a contract the deploy never completed on this network", () => {
    const path = ledger({
      sponsorFPC: { address: { testnet: "", mainnet: field("9") }, artifactHash: field("4") },
    })
    expect(() => readContractLedger(path, "0.0.3", "testnet")).toThrow(/no complete testnet facts/)
  })

  it("refuses an address with no artifact hash — a skip is not a deployment", () => {
    const path = ledger({ sponsorFPC: { address: { testnet: field("2") } } })
    expect(() => readContractLedger(path, "0.0.3", "testnet")).toThrow(/no complete testnet facts/)
  })

  it("reads only the contracts asked for", () => {
    const path = ledger({
      sponsorFPC: {
        address: { testnet: field("2") },
        artifactHashByNetwork: { testnet: field("4") },
        classIdByNetwork: { testnet: field("5") },
      },
      obsidionFPC: { address: { testnet: "" } },
    })
    expect(Object.keys(readContractLedger(path, "0.0.3", "testnet", ["sponsorFPC"]))).toEqual(["sponsorFPC"])
  })

  it("fails on a slot the ledger does not have", () => {
    expect(() => readContractLedger(ledger({}), "9.9.9", "testnet")).toThrow(/no version 9.9.9/)
  })
})
