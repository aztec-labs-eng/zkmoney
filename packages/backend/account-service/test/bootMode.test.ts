/**
 * Boot-mode selection and the resolved-config event.
 *
 * Extracted from main() so both branches are reachable without standing up the process, a database
 * or a listener.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"
import { configResolvedEvent, resolveBootConfig } from "../app.js"
import { configProfile, routedFetch } from "./fixtures/configProfile.js"
import { MANIFEST_SHARED, oxideManifest } from "./fixtures/oxideManifest.js"

const PROFILE_URL = "https://config.example/profiles/staging.json"

const bothDocuments = () =>
  routedFetch({ "config.example": configProfile(), "manifest.example": oxideManifest() })

function baseEnv(): NodeJS.ProcessEnv {
  return {
    ENABLED_SERVICES: "domain",
    ACCOUNT_RATE_LIMIT_PEPPER: "test-pepper",
    OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY: `0x${"1".repeat(64)}`,
    ALLOW_RAW_KEYS: "true",
  }
}

beforeEach(() => {
  // loadConfig still reads process.env for everything the profile does not supply.
  for (const [key, value] of Object.entries(baseEnv())) process.env[key] = value as string
  delete process.env.OXIDE_ACCOUNT_CHAIN_ID
  delete process.env.OXIDE_ACCOUNT_REGISTRY
  delete process.env.NODE_ENV
})

describe("resolveBootConfig", () => {
  it("selects profile mode when CONFIG_PROFILE_URL is set", async () => {
    const env = {
      ...process.env,
      CONFIG_PROFILE_URL: PROFILE_URL,
      CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
      NETWORK: "testnet",
    }

    const { config, provenance } = await resolveBootConfig(env, { fetchImpl: bothDocuments() })

    expect(config.registry).toBe(MANIFEST_SHARED.accountRegistry)
    expect(provenance?.profileId).toBe("staging-v5")
  })

  it("selects registry mode when it is unset, without touching the network", async () => {
    process.env.OXIDE_ACCOUNT_REGISTRY = "0x0b903b95000000000000000000000000000000aa"
    const fetchImpl = vi.fn() as unknown as typeof fetch

    const { config, provenance } = await resolveBootConfig({ ...process.env }, { fetchImpl })

    expect(config.registry).toBe("0x0b903b95000000000000000000000000000000aa")
    expect(provenance).toBeUndefined()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("treats the expected-id variable as inert on its own, so a rollback is not stranded", async () => {
    process.env.OXIDE_ACCOUNT_REGISTRY = "0x0b903b95000000000000000000000000000000aa"
    const env = { ...process.env, CONFIG_EXPECTED_PROFILE_ID: "staging-v5" }

    const { provenance } = await resolveBootConfig(env, { fetchImpl: bothDocuments() })

    expect(provenance).toBeUndefined()
  })

  it("rejects rather than falling back to env when the profile is unreachable", async () => {
    process.env.OXIDE_ACCOUNT_REGISTRY = "0x0b903b95000000000000000000000000000000aa"
    const env = {
      ...process.env,
      CONFIG_PROFILE_URL: PROFILE_URL,
      CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
      NETWORK: "testnet",
    }
    const fetchImpl = (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch

    // Falling back here would be the silent-wrong-config failure the whole change removes.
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
      manifestUrl: "https://manifest.example/staging.json",
      manifestGitSha: "5e839cdbfedb7cba359c20efa0324d52ab3af184",
      chainId: "11155111",
      // Host + digest, never the URL: a keyed provider carries its API key in the path or query,
      // and on a deployed tier this value comes from SSM.
      l1Rpc: expect.stringMatching(/^sepolia\.staging\.example \([0-9a-f]{8}\)$/),
      registry: MANIFEST_SHARED.accountRegistry,
      factory: MANIFEST_SHARED.accountFactory,
      ensDomain: MANIFEST_SHARED.ensDomain,
    })
  })
})

describe("scrubUrls", () => {
  it("redacts a keyed RPC URL out of arbitrary error text", async () => {
    const { scrubUrls } = await import("../app.js")
    // Shaped like viem's: the endpoint appears inline, in a details line, and in a stack frame.
    const viemish =
      'HTTP request failed.\nURL: https://eth-sepolia.g.alchemy.com/v2/SUPERSECRETKEY\n' +
      "Details: fetch failed\n    at request (https://eth-sepolia.g.alchemy.com/v2/SUPERSECRETKEY)"

    const scrubbed = scrubUrls(viemish)

    expect(scrubbed).not.toContain("SUPERSECRETKEY")
    expect(scrubbed).toContain("eth-sepolia.g.alchemy.com")
  })

  it.each([
    ["an IPv6 host", "https://[2001:db8::1]/rpc?key=SECRETKEY"],
    ["a paren in the path", "https://rpc.example/a)b?key=SECRETKEY"],
    ["an apostrophe sub-delimiter", "https://rpc.example/a'b?key=SECRETKEY"],
    ["a websocket endpoint", "wss://rpc.example/v2/SECRETKEY"],
    ["a trailing comma", "tried https://rpc.example/v2/SECRETKEY, then gave up"],
  ])("scrubs %s", async (_label, text) => {
    // Each of these left a suffix behind under a punctuation-terminated matcher.
    const { scrubUrls } = await import("../app.js")

    expect(scrubUrls(text)).not.toContain("SECRETKEY")
  })

  it("strips userinfo, where a credential can also hide", async () => {
    const { scrubUrls } = await import("../app.js")

    const scrubbed = scrubUrls("failed against https://user:SECRETPASS@rpc.example/path?k=SECRETKEY")

    expect(scrubbed).not.toContain("SECRETPASS")
    expect(scrubbed).not.toContain("SECRETKEY")
    expect(scrubbed).toContain("rpc.example")
  })
})
