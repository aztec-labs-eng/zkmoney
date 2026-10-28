import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { configResolvedEvent, resolveBootConfig } from "../../app.js"
import {
  PAYLINK_DIRECT_CLASS_ID,
  PAYLINK_EMAIL_CLASS_ID,
  configProfile,
  routedFetch,
} from "../fixtures/configProfile.js"
import { MANIFEST_ENTRY, oxideManifest } from "../fixtures/oxideManifest.js"

// Boot reads the executor's fee off L1; the fixture deployment's executor charges this.
vi.mock("../../src/clients.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/clients.js")>()),
  createL1PublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName !== "FEE") throw new Error(`unexpected L1 read ${functionName}`)
      return 10n ** 17n
    },
  }),
}))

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
    ACCOUNT_REGISTRATION_FEE: String(REGISTRATION_SCHEDULE_DEFAULTS.standard.fee),
    ACCOUNT_REGISTRATION_MIN: String(REGISTRATION_SCHEDULE_DEFAULTS.standard.min),
    ACCOUNT_REGISTRATION_EARNED_MIN: String(REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.min),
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
  const PINNED_PORTAL = "0x7777777777777777777777777777777777777777"
  const PINNED_L2_TOKEN = `0x${"3".repeat(64)}`
  const TICKET_ENV = {
    ACCOUNT_FREE_WAIVER_MAX: "500",
    ACCOUNT_GOLDEN_TICKET_THRESHOLD: "3000000000000000000",
    // Parameters an older deployment left in SSM; the loader still puts them in the env.
    ACCOUNT_GOLDEN_TICKET_TOKEN: `0x${"cd".repeat(32)}`,
    ACCOUNT_AZTEC_NODE_URL: "http://stale-node.example:8080",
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
    delete process.env.AZTEC_NODE_API_KEY
  })

  it("takes the token, node and paylink classes of the version CONFIG_VERSION pins", async () => {
    const profile = configProfile()
    const current = profile.versions["0.0.2"]
    profile.versions["0.0.1"] = {
      ...current,
      nodeUrl: "https://pinned-node.staging.example",
      oxide: { ...current.oxide, portal: PINNED_PORTAL },
      contracts: {
        ...current.contracts,
        paylinkDirect: { classId: PINNED_DIRECT_CLASS_ID },
        paylinkEmail: { classId: PINNED_EMAIL_CLASS_ID },
      },
    } as typeof current
    const manifest = oxideManifest()
    manifest.deployments.push({
      ...MANIFEST_ENTRY,
      label: "v5-pinned",
      portal: PINNED_PORTAL,
      l2Token: PINNED_L2_TOKEN,
    })

    const { config, provenance } = await resolveBootConfig(bootEnv({ CONFIG_VERSION: "0.0.1" }), {
      fetchImpl: routedFetch({ "config.example": profile, "manifest.example": manifest }),
    })

    expect(provenance.versionId).toBe("0.0.1")
    expect(config.goldenTicket?.token).toBe(PINNED_L2_TOKEN)
    expect(config.goldenTicket?.nodeUrl).toBe("https://pinned-node.staging.example")
    expect(config.goldenTicket?.classIds).toEqual([PINNED_DIRECT_CLASS_ID, PINNED_EMAIL_CLASS_ID])
    const event = configResolvedEvent(config, provenance)
    expect(event.goldenTicketToken).toBe(PINNED_L2_TOKEN)
    expect(event.goldenTicketNode).toMatch(/^pinned-node\.staging\.example \([0-9a-f]{8}\)$/)
    expect(event.goldenTicketClassIds).toEqual([PINNED_DIRECT_CLASS_ID, PINNED_EMAIL_CLASS_ID])
  })

  it("takes the current version's node and its deployment's token without a pin", async () => {
    const { config } = await resolveBootConfig(bootEnv(), { fetchImpl: bothDocuments() })

    expect(config.goldenTicket?.token).toBe(MANIFEST_ENTRY.l2Token)
    expect(config.goldenTicket?.nodeUrl).toBe("https://node.staging.example")
    expect(config.goldenTicket?.classIds).toEqual([PAYLINK_DIRECT_CLASS_ID, PAYLINK_EMAIL_CLASS_ID])
    expect(config.goldenTicket?.artifactManifest).toMatchObject({
      profileId: "staging-v5",
      versionId: "0.0.2",
    })
  })

  it("stays off without a threshold, whatever stale token and node values say", async () => {
    delete process.env.ACCOUNT_GOLDEN_TICKET_THRESHOLD

    const { config, provenance } = await resolveBootConfig(bootEnv(), {
      fetchImpl: bothDocuments(),
    })

    expect(config.goldenTicket).toBeUndefined()
    expect(configResolvedEvent(config, provenance).goldenTicketToken).toBeUndefined()
  })

  it("sends the node API key only as a credential, never into the boot event", async () => {
    process.env.AZTEC_NODE_API_KEY = "ticket-node-key"

    const { config, provenance } = await resolveBootConfig(bootEnv(), {
      fetchImpl: bothDocuments(),
    })

    expect(config.goldenTicket?.nodeApiKey).toBe("ticket-node-key")
    expect(JSON.stringify(configResolvedEvent(config, provenance))).not.toContain("ticket-node-key")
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

  it("refuses to boot when the selected deployment's l2Token is oxide's zero placeholder", async () => {
    const manifest = oxideManifest({ entry: { l2Token: `0x${"0".repeat(64)}` } })

    await expect(
      resolveBootConfig(bootEnv(), {
        fetchImpl: routedFetch({ "config.example": configProfile(), "manifest.example": manifest }),
      }),
    ).rejects.toThrow(/non-zero 0x 32-byte l2Token in the selected oxide deployment/)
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
