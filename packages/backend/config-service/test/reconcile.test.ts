import { describe, expect, it } from "vitest"
import { reconcileProfileFromLedger } from "../src/reconcile.ts"
import { testnetDoc } from "./helpers.ts"

const field = (digit: string) => `0x${digit.repeat(64)}`
const l1 = (digit: string) => `0x${digit.repeat(40)}`

function ledger() {
  return {
    "0.0.3": {
      adminAccount: { address: { testnet: field("a") }, artifactHash: field("b") },
      assertedToken: { address: { testnet: field("c") }, artifactHash: "" },
    },
    l1Addresses: { testnet: { token: l1("1"), portal: l1("2"), factory: l1("3") } },
  }
}

describe("reconcileProfileFromLedger", () => {
  it("projects a deployed-contracts version into one public profile band", () => {
    const profile = reconcileProfileFromLedger({
      profile: testnetDoc(),
      ledger: ledger(),
      contractVersion: "0.0.3",
      network: "testnet",
      bandId: "v5",
    })

    expect(profile.shared.l1).toEqual(testnetDoc().shared.l1)
    expect(profile.bands.v5.l1.portal).toBe(testnetDoc().bands.v5.l1.portal)
    expect(profile.bands.v5.l2).toEqual({ adminAccount: field("a"), assertedToken: field("c") })
    expect(profile.bands.v5.artifactHashes).toEqual({ adminAccount: field("b") })
  })

  it("projects L1 values only when the selected version records them for that network", () => {
    const version: Record<string, unknown> = ledger()["0.0.3"]
    version.l1Addresses = { testnet: { token: l1("4"), portal: l1("5"), paymaster: l1("6") } }
    const profile = reconcileProfileFromLedger({
      profile: testnetDoc(),
      ledger: { "0.0.3": version },
      contractVersion: "0.0.3",
      network: "testnet",
      bandId: "v5",
    })

    expect(profile.shared.l1).toEqual({ token: l1("4"), paymaster: l1("6") })
    expect(profile.bands.v5.l1.portal).toBe(l1("5"))
  })

  it("refuses a ledger with no deployed contracts instead of publishing legacy empty strings", () => {
    const empty = ledger()
    empty["0.0.3"].adminAccount.address.testnet = ""
    empty["0.0.3"].assertedToken.address.testnet = ""
    expect(() =>
      reconcileProfileFromLedger({
        profile: testnetDoc(), ledger: empty, contractVersion: "0.0.3", network: "testnet", bandId: "v5",
      }),
    ).toThrow(/no deployed testnet L2 contracts/)
  })
})
