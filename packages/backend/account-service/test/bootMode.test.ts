import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { configResolvedEvent, resolveBootConfig } from "../app.js"
import {
  PAYLINK_DIRECT_CLASS_ID,
  PAYLINK_EMAIL_CLASS_ID,
  configProfile,
  routedFetch,
} from "./fixtures/configProfile.js"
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

describe("resolveBootConfig — golden ticket", () => {
  const PINNED_DIRECT_CLASS_ID = `0x${"1".repeat(64)}`
  const PINNED_EMAIL_CLASS_ID = `0x${"2".repeat(64)}`
  const TICKET_ENV = {
    ACCOUNT_FREE_WAIVER_MAX: "500",
    ACCOUNT_GOLDEN_TICKET_THRESHOLD: "3000000000000000000",
    ACCOUNT_GOLDEN_TICKET_TOKEN: `0x${"ab".repeat(32)}`,
    ACCOUNT_AZTEC_NODE_URL: "http://localhost:8080",
    // A parameter an older deployment left in SSM; the loader still puts it in the env.
    ACCOUNT_GOLDEN_TICKET_CLASS_IDS: `0x${"33".repeat(32)},0x${"44".repeat(32)}`,
  }
  const bootEnv = (overrides: Record<string, string> = {}) => ({
    ...process.env,
    CONFIG_PROFILE_URL: PROFILE_URL,
    CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
    NETWORK: "testnet",
    ...overrides,
  })

  beforeEach(() => {
    Object.assign(process.env, TICKET_ENV)
  })
  afterEach(() => {
    for (const key of Object.keys(TICKET_ENV)) delete process.env[key]
  })

  it("verifies against the paylink classes of the version CONFIG_VERSION pins", async () => {
    const profile = configProfile()
    const current = profile.versions["0.0.2"]
    profile.versions["0.0.1"] = {
      ...current,
      contracts: {
        ...current.contracts,
        paylinkDirect: { classId: PINNED_DIRECT_CLASS_ID },
        paylinkEmail: { classId: PINNED_EMAIL_CLASS_ID },
      },
    } as typeof current

    const { config, provenance } = await resolveBootConfig(bootEnv({ CONFIG_VERSION: "0.0.1" }), {
      fetchImpl: routedFetch({ "config.example": profile, "manifest.example": oxideManifest() }),
    })

    expect(provenance.versionId).toBe("0.0.1")
    expect(config.goldenTicket?.classIds).toEqual([PINNED_DIRECT_CLASS_ID, PINNED_EMAIL_CLASS_ID])
    expect(configResolvedEvent(config, provenance).goldenTicketClassIds).toEqual([
      PINNED_DIRECT_CLASS_ID,
      PINNED_EMAIL_CLASS_ID,
    ])
  })

  it("takes the current version's paylink classes without a pin", async () => {
    const { config } = await resolveBootConfig(bootEnv(), { fetchImpl: bothDocuments() })

    expect(config.goldenTicket?.classIds).toEqual([PAYLINK_DIRECT_CLASS_ID, PAYLINK_EMAIL_CLASS_ID])
  })

  it("refuses to boot when the selected version states no paylink classes", async () => {
    const profile = configProfile({
      version: { contracts: { oidcKeyRegistry: { classId: `0x${"b".repeat(64)}` } } },
    })

    await expect(
      resolveBootConfig(bootEnv(), {
        fetchImpl: routedFetch({ "config.example": profile, "manifest.example": oxideManifest() }),
      }),
    ).rejects.toThrow(/paylinkDirect and paylinkEmail in the selected config profile version/)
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
