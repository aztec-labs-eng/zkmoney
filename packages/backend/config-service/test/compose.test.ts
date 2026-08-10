import { mkdtempSync, readFileSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import { CONTRACT_SERVICE_VERSION } from "@obsidion/core/constants"
import { composeReconcile, publishProfile, writeProfile } from "../src/compose.ts"
import type { DeployTarget } from "../src/facts.ts"
import { loadProfileFile } from "../src/profiles.ts"
import { testnetDoc, writeProfilesDir } from "./helpers.ts"

const field = (digit: string) => `0x${digit.repeat(64)}`

function target(overrides: Partial<DeployTarget> = {}): DeployTarget {
  return {
    target: "staging",
    awsAccountId: "482881544723",
    awsRegion: "eu-west-2",
    ssmPrefix: "/obsidion/staging",
    contracts: { network: "testnet" },
    config: { profile: "testnet", band: "v5" },
    ...overrides,
  }
}

function writeLedger(slot = CONTRACT_SERVICE_VERSION): string {
  const path = join(mkdtempSync(join(tmpdir(), "compose-test-")), "deployed-contracts.json")
  writeFileSync(
    path,
    JSON.stringify({
      [slot]: {
        adminAccount: { address: { testnet: field("a") }, artifactHash: field("b") },
      },
    }),
  )
  return path
}

describe("composeReconcile", () => {
  it("derives profile, band, and slot from the target and reports leaf changes", () => {
    const result = composeReconcile({
      target: target(),
      profilesDir: writeProfilesDir([testnetDoc()]),
      ledgerPath: writeLedger(),
    })
    expect(result.next.bands.v5.l2).toEqual({ adminAccount: field("a") })
    expect(result.changes.some((c) => c.includes("bands.v5.l2.adminAccount"))).toBe(true)
    expect(result.changes.some((c) => c.startsWith("- bands.v5.l2.sponsorFPC"))).toBe(true)
  })

  it("reports no changes when the profile already matches the ledger", () => {
    const dir = writeProfilesDir([testnetDoc()])
    const ledgerPath = writeLedger()
    const first = composeReconcile({ target: target(), profilesDir: dir, ledgerPath })
    writeProfile(first)
    const second = composeReconcile({ target: target(), profilesDir: dir, ledgerPath })
    expect(second.changes).toEqual([])
  })

  it("writes a document that still loads strictly", () => {
    const result = composeReconcile({
      target: target(),
      profilesDir: writeProfilesDir([testnetDoc()]),
      ledgerPath: writeLedger(),
    })
    writeProfile(result)
    expect(loadProfileFile(result.profilePath).profile.bands.v5.l2).toEqual({ adminAccount: field("a") })
    expect(readFileSync(result.profilePath, "utf8").endsWith("\n")).toBe(true)
  })

  it("honors slot and band overrides", () => {
    const result = composeReconcile({
      target: target(),
      slot: "9.9.9",
      band: "v4",
      profilesDir: writeProfilesDir([testnetDoc()]),
      ledgerPath: writeLedger("9.9.9"),
    })
    expect(result.next.bands.v4.l2).toEqual({ adminAccount: field("a") })
    expect(result.next.bands.v5.l2).toEqual(testnetDoc().bands.v5.l2)
  })

  it("refuses a target without config defaults", () => {
    expect(() => composeReconcile({ target: target({ config: undefined }) })).toThrow(/no config defaults/)
  })

  it("refuses a target whose deploy network differs from the profile's", () => {
    expect(() =>
      composeReconcile({
        target: target({ contracts: { network: "mainnet" } }),
        profilesDir: writeProfilesDir([testnetDoc()]),
        ledgerPath: writeLedger(),
      }),
    ).toThrow(/mainnet.*testnet/)
  })
})

describe("publishProfile", () => {
  it("resolves facts from SSM, uploads the stamped document, and invalidates", async () => {
    const dir = writeProfilesDir([testnetDoc()])
    const calls: any[] = []
    const message = await publishProfile(target(), join(dir, "testnet.json"), {
      ssm: {
        send: async () =>
          ({
            Parameters: [
              { Name: "/obsidion/staging/facts/config-service/bucket", Value: "profile-bucket" },
              { Name: "/obsidion/staging/facts/config-service/distribution-id", Value: "D1" },
            ],
          }) as any,
      },
      s3: { send: async (cmd: any) => void calls.push(cmd.input) },
      cloudfront: { send: async (cmd: any) => void calls.push(cmd.input) },
    })
    expect(calls[0].Bucket).toBe("profile-bucket")
    expect(calls[0].Key).toBe("profiles/testnet.json")
    expect(JSON.parse(calls[0].Body).gitSha).toMatch(/^[0-9a-f]{40}$/)
    expect(calls[1].DistributionId).toBe("D1")
    expect(calls[1].InvalidationBatch.Paths.Items).toEqual(["/profiles/testnet.json"])
    expect(message).toContain("published testnet → s3://profile-bucket/profiles/testnet.json")
  })
})
