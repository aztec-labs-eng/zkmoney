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
      // Oxide's and the bundler's L1 surface. It lives in the ledger but belongs to no profile
      // contract, so it must not leak into the facts as a contract named `portal`.
      l1Addresses: { testnet: { portal: l1("1") }, mainnet: { portal: l1("8") } },
    })
    expect(readContractLedger(path, "0.0.3", "testnet")).toEqual({
      adminAccount: { address: field("2"), artifactHash: field("4"), classId: field("5") },
    })
  })

  it("honors a legacy flat artifact hash", () => {
    const path = ledger({
      sponsorFPC: {
        address: { testnet: field("2") },
        artifactHash: field("4"),
        classIdByNetwork: { testnet: field("5") },
      },
    })
    // A pre-network-scoped hash is still evidence for drift detection on this network.
    expect(readContractLedger(path, "0.0.3", "testnet").sponsorFPC).toEqual({
      address: field("2"),
      artifactHash: field("4"),
      classId: field("5"),
    })
  })

  it("never lends another network's class id to this one", () => {
    const path = ledger({
      sponsorFPC: {
        address: { testnet: field("2") },
        artifactHash: field("4"),
        classIdByNetwork: { mainnet: field("7") },
      },
    })
    // Publishing mainnet's class id against a testnet address would tell a wallet to verify the
    // instance against code testnet never ran. It fails rather than dropping the class id, because
    // an L2 entry with no class is one the wallet cannot verify at all.
    expect(() => readContractLedger(path, "0.0.3", "testnet")).toThrow(/missing classIdByNetwork/)
  })

  it("reads a class-only contract by its class id, and invents no address", () => {
    const path = ledger({
      obsidionAccountAlpha: { classIdByNetwork: { testnet: field("6") } },
    })
    // The ledger keys this one by its deploy name; the profile calls it `alphaAccount`.
    expect(readContractLedger(path, "0.0.3", "testnet")).toEqual({
      alphaAccount: { classId: field("6") },
    })
  })

  it("carries a policy-bearing contract's network-scoped metadata", () => {
    const manifest = { version: 1, depth: 6, root: field("a"), entries: [] }
    const path = ledger({
      claimFpc: {
        address: { testnet: field("2") },
        artifactHashByNetwork: { testnet: field("4") },
        classIdByNetwork: { testnet: field("5") },
        configHash: { testnet: field("3") },
        policyManifest: { testnet: manifest },
      },
    })
    expect(readContractLedger(path, "0.0.3", "testnet").claimFpc.meta).toEqual({
      configHash: field("3"),
      policyManifest: manifest,
    })
  })

  it("skips a ledger row no profile carries", () => {
    // `assertedToken` is oxide's consolidated token, reached through the manifest pointer. Its row
    // is an empty placeholder, and reading it used to fail the entire reconcile.
    const path = ledger({
      assertedToken: { address: { testnet: "", mainnet: "", sandbox: "" }, artifactHash: "" },
      obsidionAccountAlpha: { classIdByNetwork: { testnet: field("6") } },
    })
    expect(Object.keys(readContractLedger(path, "0.0.3", "testnet"))).toEqual(["alphaAccount"])
  })

  it("refuses a standing environment fact, which no deploy records", () => {
    expect(() => readContractLedger(ledger({}), "0.0.3", "testnet", ["accountFactory"])).toThrow(
      /standing environment fact/,
    )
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
