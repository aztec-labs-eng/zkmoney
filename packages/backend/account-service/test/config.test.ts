import { afterEach, describe, expect, it } from "vitest"

import { loadConfig } from "../src/config.js"

const ADDR = { registry: "0x1111111111111111111111111111111111111111" }
const KMS_ARN = "arn:aws:kms:us-east-1:0:key/domain"

const ORIGINAL_ENV = { ...process.env }

// Keys loadConfig reads — cleared before each scenario so a dev's shell env can't
// leak into the assertions, and restored afterEach.
function clearAccountEnv() {
  for (const k of Object.keys(process.env)) {
    if (
      k.startsWith("OXIDE_ACCOUNT_") ||
      k.startsWith("ACCOUNT_") ||
      k === "OXIDE_REGISTRATION_CONTROLLER" ||
      k === "ENABLED_SERVICES" ||
      k === "IS_TEST_MODE" ||
      k === "ALLOW_RAW_KEYS" ||
      k === "ALLOW_TEST_MODE"
    ) {
      delete process.env[k]
    }
  }
}

// A live-dev (Sepolia) environment — the production-shaped happy path: no raw keys, not
// IS_TEST_MODE.
function setDevLiveEnv() {
  clearAccountEnv()
  Object.assign(process.env, {
    ENABLED_SERVICES: "domain",
    IS_TEST_MODE: "false",
    OXIDE_ACCOUNT_CHAIN_ID: "11155111",
    OXIDE_ACCOUNT_REGISTRY: ADDR.registry,
    OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN: KMS_ARN,
    ACCOUNT_RATE_LIMIT_PEPPER: "test-pepper",
  })
}

afterEach(() => {
  clearAccountEnv()
  Object.assign(process.env, ORIGINAL_ENV)
})

describe("loadConfig — accepted credentials", () => {
  it("accepts bootstrap-key alone by default (the only credential this tier supports)", () => {
    setDevLiveEnv()
    expect(loadConfig().acceptedCredentials).toEqual(["bootstrap-key"])
  })

  it("refuses an unknown credential name", () => {
    setDevLiveEnv()
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS = "app-attest"
    expect(() => loadConfig()).toThrow(/unknown credential/)
  })

  it("refuses an unknown sub-service name — paymaster/bundler/xauth no longer exist", () => {
    setDevLiveEnv()
    process.env.ENABLED_SERVICES = "domain,paymaster"
    expect(() => loadConfig()).toThrow(/unknown sub-service/)
  })
})

describe("loadConfig — registration terms", () => {
  it("defaults the reduced cap to 0 (disabled), so a tier must opt IN to reduced-schedule grants", () => {
    setDevLiveEnv()
    expect(loadConfig().reducedTermsMax).toBe(0)
  })

  it("takes an explicit cap (env stays ACCOUNT_FREE_WAIVER_MAX for deploy compatibility)", () => {
    setDevLiveEnv()
    process.env.ACCOUNT_FREE_WAIVER_MAX = "500"
    expect(loadConfig().reducedTermsMax).toBe(500)
  })

  it("leaves terms issuance off without OXIDE_REGISTRATION_CONTROLLER, schedules defaulting to 0", () => {
    setDevLiveEnv()
    const config = loadConfig()
    expect(config.registrationController).toBeUndefined()
    expect(config.registrationFee).toBe(0n)
    expect(config.registrationMin).toBe(0n)
    expect(config.waivedFee).toBe(0n)
    expect(config.waivedMin).toBe(0n)
  })

  it("with a terms contract set, requires the standard schedule and parses all four amounts", () => {
    setDevLiveEnv()
    process.env.OXIDE_REGISTRATION_CONTROLLER = `0x${"44".repeat(20)}`
    expect(() => loadConfig()).toThrow(/ACCOUNT_REGISTRATION_FEE/)
    process.env.ACCOUNT_REGISTRATION_FEE = "1000000000000000000"
    expect(() => loadConfig()).toThrow(/ACCOUNT_REGISTRATION_MIN/)
    process.env.ACCOUNT_REGISTRATION_MIN = "10000000000000000000"
    process.env.ACCOUNT_WAIVED_REGISTRATION_FEE = "0"
    process.env.ACCOUNT_WAIVED_REGISTRATION_MIN = "0"
    const config = loadConfig()
    expect(config.registrationController).toBe(`0x${"44".repeat(20)}`)
    expect(config.registrationFee).toBe(1_000_000_000_000_000_000n)
    expect(config.registrationMin).toBe(10_000_000_000_000_000_000n)
    expect(config.waivedFee).toBe(0n)
    expect(config.waivedMin).toBe(0n)
  })

  it("refuses a negative or non-integer amount", () => {
    setDevLiveEnv()
    process.env.OXIDE_REGISTRATION_CONTROLLER = `0x${"44".repeat(20)}`
    process.env.ACCOUNT_REGISTRATION_FEE = "-1"
    process.env.ACCOUNT_REGISTRATION_MIN = "10"
    expect(() => loadConfig()).toThrow(/non-negative/)
    process.env.ACCOUNT_REGISTRATION_FEE = "1.5"
    expect(() => loadConfig()).toThrow(/base-10 integer/)
  })
})

describe("loadConfig — domain signer", () => {
  it("builds a live-dev config off a KMS key, no a1 fields left to populate", () => {
    setDevLiveEnv()
    const config = loadConfig()
    expect(config.chainId).toBe(11155111n)
    expect(config.enabledServices).toEqual(["domain"])
    expect(config.IS_TEST_MODE).toBe(false)
    expect(config.domainOwnerKmsKeyArn).toBe(KMS_ARN)
    expect(config.domainOwnerPrivateKey).toBeUndefined()
  })

  it("requires exactly one of a raw domainOwner key or a KMS arn", () => {
    setDevLiveEnv()
    delete process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN
    expect(() => loadConfig()).toThrow(/exactly one of/)
  })

  it("wires an L1 RPC URL through for the domain signer's chain clock when configured", () => {
    setDevLiveEnv()
    process.env.OXIDE_ACCOUNT_L1_RPC_URL = "https://sepolia.example/rpc"
    expect(loadConfig().l1RpcUrl).toBe("https://sepolia.example/rpc")
  })

  it("leaves l1RpcUrl unset when not configured — the signer falls back to wall time", () => {
    setDevLiveEnv()
    expect(loadConfig().l1RpcUrl).toBeUndefined()
  })
})
