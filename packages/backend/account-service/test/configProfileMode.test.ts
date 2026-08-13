/**
 * loadConfig in profile mode.
 *
 * Kept out of config.test.ts so the pre-existing registry-mode scenarios there stay untouched —
 * editing one of those would be the signal that this change leaked into the default path.
 */

import { beforeEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import { loadConfig, type ProfileSuppliedConfig } from "../src/config.js"

const PROFILE: ProfileSuppliedConfig = {
  chainId: 11155111n,
  l1RpcUrl: "https://profile.example/rpc",
  registry: "0xf6f71b313ce6b2da11e17c8bd80fb11af9887cec" as Address,
  factory: "0x345e6f6b7a07f3010a2c7056c8bf4e412ca2dfec" as Address,
  ensDomain: "oxidestaging.eth",
}

const OWNED_KEYS = [
  "OXIDE_ACCOUNT_CHAIN_ID",
  "OXIDE_ACCOUNT_L1_RPC_URL",
  "OXIDE_ACCOUNT_REGISTRY",
  "OXIDE_ACCOUNT_FACTORY",
  "OXIDE_ACCOUNT_ENS_DOMAIN",
  "ENABLED_SERVICES",
  "IS_TEST_MODE",
  "ALLOW_TEST_MODE",
  "ALLOW_RAW_KEYS",
  "ACCOUNT_RATE_LIMIT_PEPPER",
  "OXIDE_ACCOUNT_PIMLICO_API_KEY",
  "OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY",
  "NODE_ENV",
]

beforeEach(() => {
  for (const key of OWNED_KEYS) delete process.env[key]
  delete process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY
  process.env.ACCOUNT_RATE_LIMIT_PEPPER = "test-pepper"
  // The domain signer needs one custody source; unrelated to what these cases assert.
  process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = `0x${"1".repeat(64)}`
  process.env.ALLOW_RAW_KEYS = "true"
})

describe("loadConfig — profile mode", () => {
  it("takes all five values from the profile with none of the env vars set", () => {
    process.env.ENABLED_SERVICES = "domain,paymaster,bundler"
    process.env.OXIDE_ACCOUNT_PIMLICO_API_KEY = "pimlico-key"

    const config = loadConfig(PROFILE)

    expect(config.chainId).toBe(PROFILE.chainId)
    expect(config.l1RpcUrl).toBe(PROFILE.l1RpcUrl)
    expect(config.registry).toBe(PROFILE.registry)
    expect(config.factory).toBe(PROFILE.factory)
    expect(config.ensDomain).toBe(PROFILE.ensDomain)
  })

  it("ignores conflicting identity env vars rather than merging them", () => {
    process.env.ENABLED_SERVICES = "domain,paymaster,bundler"
    process.env.OXIDE_ACCOUNT_PIMLICO_API_KEY = "pimlico-key"
    process.env.OXIDE_ACCOUNT_CHAIN_ID = "1"
    process.env.OXIDE_ACCOUNT_REGISTRY = "0x0b903b95000000000000000000000000000000aa"
    process.env.OXIDE_ACCOUNT_FACTORY = "0xd06ece56000000000000000000000000000000bb"
    process.env.OXIDE_ACCOUNT_ENS_DOMAIN = "stale.eth"

    const config = loadConfig(PROFILE)

    expect(config.chainId).toBe(PROFILE.chainId)
    expect(config.registry).toBe(PROFILE.registry)
    expect(config.factory).toBe(PROFILE.factory)
    expect(config.ensDomain).toBe(PROFILE.ensDomain)
  })

  it("keeps a configured L1 RPC endpoint, which the profile must not displace", () => {
    // The exception to profile-wins. A keyed endpoint is a credential and lives in SSM; a profile
    // is served publicly so it can only carry a public node. If the document won here, enabling
    // profile mode would move a funded operator off its paid provider without saying so.
    process.env.ENABLED_SERVICES = "domain,paymaster,bundler"
    process.env.OXIDE_ACCOUNT_PIMLICO_API_KEY = "pimlico-key"
    process.env.OXIDE_ACCOUNT_L1_RPC_URL = "https://paid.example/rpc?key=secret"

    const config = loadConfig(PROFILE)

    expect(config.l1RpcUrl).toBe("https://paid.example/rpc?key=secret")
  })

  it("falls back to the profile's endpoint when no env is configured", () => {
    process.env.ENABLED_SERVICES = "domain,paymaster,bundler"
    process.env.OXIDE_ACCOUNT_PIMLICO_API_KEY = "pimlico-key"

    const config = loadConfig(PROFILE)

    expect(config.l1RpcUrl).toBe(PROFILE.l1RpcUrl)
  })

  it("still enforces unrelated required env", () => {
    // The profile supplies five values; it does not soften anything else.
    delete process.env.ACCOUNT_RATE_LIMIT_PEPPER
    process.env.ENABLED_SERVICES = "domain"

    expect(() => loadConfig(PROFILE)).toThrow(/ACCOUNT_RATE_LIMIT_PEPPER/)
  })

  it("supplies the whole set even on a domain-only tier", () => {
    // Registry mode gates l1RpcUrl/factory behind wantsA1; profile resolution validates the
    // complete set up front, so there is nothing to relax here.
    process.env.ENABLED_SERVICES = "domain"

    const config = loadConfig(PROFILE)

    expect(config.l1RpcUrl).toBe(PROFILE.l1RpcUrl)
    expect(config.factory).toBe(PROFILE.factory)
  })
})

describe("loadConfig — test-mode gate counts a profile chain id as explicit", () => {
  it("accepts IS_TEST_MODE with a profile chain id and no env var", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.ENABLED_SERVICES = "domain"

    expect(() => loadConfig({ ...PROFILE, chainId: 31337n })).not.toThrow()
  })

  it("still refuses IS_TEST_MODE when neither source supplies one", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.ENABLED_SERVICES = "domain"

    expect(() => loadConfig()).toThrow(/OXIDE_ACCOUNT_CHAIN_ID unset/)
  })

  it("still refuses a profile chain id that is not a dev chain", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.ENABLED_SERVICES = "domain"

    // Explicit is not the same as permitted — the allowlist still applies.
    expect(() => loadConfig(PROFILE)).toThrow(/chainId 11155111/)
  })
})
