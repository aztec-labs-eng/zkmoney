/**
 * Endpoint overrides have to be reachable from the actual CLI, not just from ConfigOverrides — a
 * precedence table whose top row only a unit test can set is not an operator feature. Identity
 * values (the oxide pointer, the chain id) deliberately have no flag: they come from the document
 * and nothing displaces them.
 *
 * Importing cli.ts must not execute the CLI; the direct-entry guard is what allows this file.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { buildConfig, createProgram } from "../src/cli.ts"
import { resolveConfig } from "../src/config.ts"

const KEYS = [
  "XMTP_BOT_CONFIG_PROFILE_URL",
  "XMTP_BOT_CONFIG_EXPECTED_PROFILE_ID",
  "XMTP_BOT_CONFIG_VERSION",
  "L1_RPC_URL",
  "NETWORK",
]
const saved: Record<string, string | undefined> = {}

beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k]
    delete process.env[k]
  }
})
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  vi.unstubAllGlobals()
})

const PROFILE_URL = "https://config.example/profiles/sandbox.json"

const profile = {
  profileId: "sandbox",
  network: "sandbox",
  publishedAt: "2026-08-01T10:00:00.000Z",
  shared: { l1ChainId: 31337, xmtpEnv: "local", rollupVersion: "1" },
  current: "0.0.1",
  versions: {
    "0.0.1": {
      schemaVersion: "1",
      deployedAt: "2026-08-01T10:00:00.000Z",
      nodeUrl: "http://localhost:8080",
      l1RpcUrl: "http://localhost:8545",
      accountServiceUrl: "http://localhost:5060",
      zkmoneyApiUrl: "http://localhost:5070",
      paylinkDomain: "http://localhost:3000",
      oxide: {
        manifestUrl: "http://localhost:8083/oxide/sandbox.json",
        stack: "v5",
        expectedGitSha: "5e839cdbfedb7cba359c20efa0324d52ab3af184",
        expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
      },
      contracts: { accountFactory: { address: `0x${"a".repeat(40)}` } },
    },
  },
}

const serving = (async () =>
  new Response(JSON.stringify(profile), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as unknown as typeof fetch

/**
 * Parse argv through a FRESH program, then build config off it — no command action runs.
 *
 * Fresh per call is load-bearing: Commander keeps option values on the instance and `parseOptions`
 * does not clear them, so a shared program would let one case pass off the previous case's argv.
 */
async function parseAndBuild(argv: string[]) {
  const program = createProgram()
  program.parseOptions(argv)
  return await buildConfig(program, { needsRollupId: false })
}

describe("CLI flags reach the resolved config", () => {
  test("--l1-rpc-url lands", async () => {
    // The only endpoint override left. Identity values — the oxide pointer and chain id — come from
    // the profile and have no flag on purpose. The CLI has no fetch-injection seam, so the global
    // fetch serves the document.
    vi.stubGlobal("fetch", serving)
    const { config } = await parseAndBuild([
      "--config-profile-url",
      PROFILE_URL,
      "--l1-rpc-url",
      "http://flag-rpc:8545",
    ])

    expect(config.l1RpcUrl).toBe("http://flag-rpc:8545")
  })

  test("a flag beats the env var", async () => {
    vi.stubGlobal("fetch", serving)
    process.env.L1_RPC_URL = "http://env-rpc:8545"

    const { config } = await parseAndBuild([
      "--config-profile-url",
      PROFILE_URL,
      "--l1-rpc-url",
      "http://flag-rpc:8545",
    ])

    expect(config.l1RpcUrl).toBe("http://flag-rpc:8545")
  })

  test("a missing profile URL is fatal from the CLI too", async () => {
    await expect(parseAndBuild([])).rejects.toThrow(/XMTP_BOT_CONFIG_PROFILE_URL/)
  })
})

describe("the oxide pointer is profile identity, not an override", () => {
  test("OXIDE_MANIFEST_URL and _VERSION cannot move the pointer in profile mode", async () => {
    // The bot auto-loads .env from five locations, so an env var here is not "explicit" in any
    // useful sense — and moving the pointer silently is the split the single-pointer rule exists to
    // prevent. To point elsewhere on sandbox, edit the sandbox profile.
    process.env.OXIDE_MANIFEST_URL = "http://stale-from-a-dotenv/x.json"
    process.env.OXIDE_MANIFEST_VERSION = "v4"

    const config = await resolveConfig({ configProfileUrl: PROFILE_URL, fetchImpl: serving })

    expect(config.oxidePointer.manifestUrl).toBe("http://localhost:8083/oxide/sandbox.json")
    expect(config.oxidePointer.version).toBe("v5")
    // And the pin survives, because nothing displaced the pointer it describes.
    expect(config.oxidePointer.expectedGitSha).toBe(
      "5e839cdbfedb7cba359c20efa0324d52ab3af184",
    )

    delete process.env.OXIDE_MANIFEST_URL
    delete process.env.OXIDE_MANIFEST_VERSION
  })
})
