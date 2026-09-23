import { beforeEach, describe, expect, it, vi } from "vitest"
import { configResolvedEvent, resolveBootConfig } from "../app.js"
import { configProfile, routedFetch } from "./fixtures/configProfile.js"
import { MANIFEST_ENTRY, oxideManifest } from "./fixtures/oxideManifest.js"

const PROFILE_URL = "https://config.example/profiles/staging.json"

const bothDocuments = () =>
  routedFetch({ "config.example": configProfile(), "manifest.example": oxideManifest() })

function baseEnv(): NodeJS.ProcessEnv {
  return {
    ENABLED_SERVICES: "domain",
    ACCOUNT_RATE_LIMIT_PEPPER: "test-pepper",
    OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY: `0x${"1".repeat(64)}`,
    ALLOW_RAW_KEYS: "true",
    // The fixture manifest carries a RegistrationController, which makes both schedules mandatory.
    ACCOUNT_REGISTRATION_FEE: "10000000000000000000",
    ACCOUNT_REGISTRATION_MIN: "5000000000000000000",
    ACCOUNT_REGISTRATION_EARNED_MIN: "4400000000000000000",
  }
}

beforeEach(() => {
  // loadConfig still reads process.env for everything the profile does not supply.
  for (const [key, value] of Object.entries(baseEnv())) process.env[key] = value as string
  delete process.env.NODE_ENV
  // A shell-leaked override would change both the resolved endpoint and its reported source.
  delete process.env.OXIDE_ACCOUNT_L1_RPC_URL
})

describe("resolveBootConfig", () => {
  it("resolves the profile CONFIG_PROFILE_URL names", async () => {
    const env = {
      ...process.env,
      CONFIG_PROFILE_URL: PROFILE_URL,
      CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
      NETWORK: "testnet",
    }

    const { config, provenance } = await resolveBootConfig(env, { fetchImpl: bothDocuments() })

    expect(config.registry).toBe(MANIFEST_ENTRY.nameRegistry)
    expect(provenance.profileId).toBe("staging-v5")
  })

  it("refuses without CONFIG_PROFILE_URL — there is no other config source, and nothing is fetched", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch

    await expect(resolveBootConfig({ ...process.env }, { fetchImpl })).rejects.toThrow(
      /CONFIG_PROFILE_URL is required/,
    )
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("the expected-id variable alone is not a boot config either", async () => {
    const env = { ...process.env, CONFIG_EXPECTED_PROFILE_ID: "staging-v5" }

    await expect(resolveBootConfig(env, { fetchImpl: bothDocuments() })).rejects.toThrow(
      /CONFIG_PROFILE_URL is required/,
    )
  })

  it("rejects rather than degrading when the profile is unreachable", async () => {
    const env = {
      ...process.env,
      CONFIG_PROFILE_URL: PROFILE_URL,
      CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
      NETWORK: "testnet",
    }
    const fetchImpl = (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch

    await expect(resolveBootConfig(env, { fetchImpl })).rejects.toThrow()
  })
})

describe("configResolvedEvent", () => {
  it("serializes to a stable shape with chainId as a decimal string", async () => {
    const env = {
      ...process.env,
      CONFIG_PROFILE_URL: PROFILE_URL,
      CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
      NETWORK: "testnet",
    }
    const { config, provenance } = await resolveBootConfig(env, { fetchImpl: bothDocuments() })

    // Assert the SERIALIZED form: a bigint left in place throws here, which is the failure that
    // would otherwise only appear on a deployed tier.
    const event = JSON.parse(JSON.stringify(configResolvedEvent(config, provenance!)))

    // The credential must not survive serialization anywhere in the payload.
    expect(JSON.stringify(event)).not.toContain("/rpc")

    expect(event).toEqual({
      event: "account-service.config.resolved",
      profileId: "staging-v5",
      versionId: "0.0.2",
      network: "testnet",
      profileUrl: PROFILE_URL,
      manifestUrl: "https://manifest.example/staging.v4.json",
      manifestGitSha: "5e839cdbfedb7cba359c20efa0324d52ab3af184",
      chainId: "11155111",
      // Host + digest, never the URL: a keyed provider carries its API key in the path or query,
      // and on a deployed tier this value comes from SSM.
      l1Rpc: expect.stringMatching(/^sepolia\.staging\.example \([0-9a-f]{8}\)$/),
      l1RpcSource: "profile",
      registry: MANIFEST_ENTRY.nameRegistry,
      registrationController: MANIFEST_ENTRY.registrationController,
      registrationControllerSource: "manifest",
    })
  })
})
