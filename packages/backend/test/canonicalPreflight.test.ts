import { describe, expect, it } from "vitest"
import { inspectCanonicalCompatibility } from "../src/canonicalPreflight.js"

type Target = { profileId: string; network: string }

const production: Target = { profileId: "prod-v5", network: "mainnet" }
const staging: Target = { profileId: "staging-v5", network: "testnet" }

// A schema-valid profile for either tier; a mainnet document must pin the oxide cut.
const profile = ({ profileId, network }: Target) => ({
  profileId,
  network,
  publishedAt: "2026-08-13T00:00:00Z",
  shared:
    network === "mainnet"
      ? { l1ChainId: 1, xmtpEnv: "production", rollupVersion: "1" }
      : { l1ChainId: 11155111, xmtpEnv: "dev", rollupVersion: "1821665230" },
  current: "0.4.0",
  versions: {
    "0.4.0": {
      schemaVersion: "1",
      gitSha: "a".repeat(40),
      deployedAt: "2026-08-19T08:11:59Z",
      nodeUrl: "https://node.example",
      l1RpcUrl: "https://l1.example",
      accountServiceUrl: "https://account.example",
      zkmoneyApiUrl: "https://api.example",
      paylinkDomain: "https://paylink.example",
      oxide: {
        manifestUrl: "https://manifest.invalid/prod.v4.json",
        portal: "0x" + "01".repeat(20),
        ...(network === "mainnet" ? { expectedGitSha: "b".repeat(40) } : {}),
      },
      contracts: {
        claimFpc: {
          address: "0x" + "0c".repeat(32),
          classId: "0x" + "1c".repeat(32),
          meta: { configHash: "0x" + "3c".repeat(32), policyManifest: { version: 1, entries: [] } },
        },
        paylinkDirect: { classId: "0x" + "2c".repeat(32) },
      },
      vkeys: { zkJwtVkeyHash: "0x" + "2e".repeat(32) },
    },
  },
})

// Every check below stops before a node or artifact read, so the input needs no live network:
// the authorized node differs from the profile's node, so the first node use stops the run.
const input = (owner: Target, target: Target) => ({
  profile: profile(owner),
  artifacts: {},
  portal: "0x" + "01".repeat(20),
  manifestUrl: "https://manifest.invalid/prod.v4.json",
  nodeUrl: "https://authorized.example",
  nodeApiKey: "key",
  profileId: target.profileId,
  network: target.network,
})

describe("inspectCanonicalCompatibility", () => {
  it("refuses a profile that belongs to another canonical target", async () => {
    for (const [owner, target] of [
      [staging, production],
      [production, staging],
    ]) {
      await expect(inspectCanonicalCompatibility(input(owner, target))).rejects.toThrow(
        /selected canonical target/,
      )
    }
  })

  it("passes the production profile through the identity check for the production target", async () => {
    await expect(inspectCanonicalCompatibility(input(production, production))).rejects.toThrow(
      /Historical node differs/,
    )
  })
})
