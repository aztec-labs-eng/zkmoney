import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import { beforeEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import { loadConfig, type ProfileSuppliedConfig } from "../../src/config.js"

const PROFILE: ProfileSuppliedConfig = {
  chainId: 11155111n,
  l1RpcUrl: "https://profile.example/rpc",
  registry: "0xf6f71b313ce6b2da11e17c8bd80fb11af9887cec" as Address,
  registrationController: "0x5555555555555555555555555555555555555555" as Address,
  l2Token: `0x${"ab".repeat(32)}`,
  nodeUrl: "https://node.profile.example",
}

const OWNED_KEYS = [
  "OXIDE_ACCOUNT_CHAIN_ID",
  "OXIDE_ACCOUNT_L1_RPC_URL",
  "OXIDE_ACCOUNT_REGISTRY",
  "OXIDE_REGISTRATION_CONTROLLER",
  "ENABLED_SERVICES",
  "IS_TEST_MODE",
  "ALLOW_TEST_MODE",
  "ALLOW_RAW_KEYS",
  "ACCOUNT_RATE_LIMIT_PEPPER",
  "ACCOUNT_REGISTRATION_FEE",
  "ACCOUNT_REGISTRATION_MIN",
  "ACCOUNT_REGISTRATION_EARNED_MIN",
  "NODE_ENV",
]

beforeEach(() => {
  for (const key of OWNED_KEYS) delete process.env[key]
  delete process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY
  process.env.ACCOUNT_RATE_LIMIT_PEPPER = "test-pepper"
  process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = `0x${"1".repeat(64)}`
  process.env.ALLOW_RAW_KEYS = "true"
  process.env.ENABLED_SERVICES = "domain"
  // A resolved controller makes both schedules' amounts mandatory.
  process.env.ACCOUNT_REGISTRATION_FEE = String(REGISTRATION_SCHEDULE_DEFAULTS.standard.fee)
  process.env.ACCOUNT_REGISTRATION_MIN = String(REGISTRATION_SCHEDULE_DEFAULTS.standard.min)
  process.env.ACCOUNT_REGISTRATION_EARNED_MIN = String(
    REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.min,
  )
})

describe("loadConfig — profile mode", () => {
  it("takes every chain-bound value from the profile with none of the env vars set", () => {
    const config = loadConfig(PROFILE)

    expect(config.chainId).toBe(PROFILE.chainId)
    expect(config.l1RpcUrl).toBe(PROFILE.l1RpcUrl)
    expect(config.registry).toBe(PROFILE.registry)
    expect(config.registrationController).toBe(PROFILE.registrationController)
  })

  it("the retired address env vars are inert — the profile is the only source", () => {
    process.env.OXIDE_ACCOUNT_CHAIN_ID = "1"
    process.env.OXIDE_ACCOUNT_REGISTRY = "0x0b903b95000000000000000000000000000000aa"
    process.env.OXIDE_REGISTRATION_CONTROLLER = "0xd06ece56000000000000000000000000000000bb"

    const config = loadConfig(PROFILE)

    expect(config.chainId).toBe(PROFILE.chainId)
    expect(config.registry).toBe(PROFILE.registry)
    expect(config.registrationController).toBe(PROFILE.registrationController)
  })

  it("keeps a configured L1 RPC endpoint, which the profile must not displace", () => {
    // The exception to profile-wins. A keyed endpoint is a credential and lives in SSM; a profile
    // is served publicly so it can only carry a public node. If the document won here, enabling
    // profile mode would move a funded operator off its paid provider without saying so.
    process.env.OXIDE_ACCOUNT_L1_RPC_URL = "https://paid.example/rpc?key=secret"

    const config = loadConfig(PROFILE)

    expect(config.l1RpcUrl).toBe("https://paid.example/rpc?key=secret")
  })

  it("falls back to the profile's endpoint when no env is configured", () => {
    const config = loadConfig(PROFILE)

    expect(config.l1RpcUrl).toBe(PROFILE.l1RpcUrl)
  })

  it("still enforces unrelated required env", () => {
    delete process.env.ACCOUNT_RATE_LIMIT_PEPPER

    expect(() => loadConfig(PROFILE)).toThrow(/ACCOUNT_RATE_LIMIT_PEPPER/)
  })
})

describe("loadConfig — test-mode gate reads the profile chain id", () => {
  it("accepts IS_TEST_MODE on a dev-chain profile", () => {
    process.env.IS_TEST_MODE = "true"

    expect(() => loadConfig({ ...PROFILE, chainId: 31337n })).not.toThrow()
  })

  it("refuses a profile chain id that is not a dev chain", () => {
    process.env.IS_TEST_MODE = "true"

    // The allowlist applies to whatever the profile says — a public chain never gets the bypass.
    expect(() => loadConfig(PROFILE)).toThrow(/chainId 11155111/)
  })
})
