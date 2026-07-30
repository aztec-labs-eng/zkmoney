import { afterEach, describe, expect, it } from "vitest"

import { GRANT_DEADLINE_MARGIN_SECONDS, loadConfig } from "../src/config.js"

const ADDR = {
  registry: "0x1111111111111111111111111111111111111111",
  factory: "0x2222222222222222222222222222222222222222",
  paymaster: "0x3333333333333333333333333333333333333333",
}
const RAW_KEY = "0x" + "1".repeat(64)

const ORIGINAL_ENV = { ...process.env }

// Keys loadConfig reads — cleared before each scenario so a dev's shell env can't
// leak into the assertions, and restored afterEach.
function clearAccountEnv() {
  for (const k of Object.keys(process.env)) {
    if (
      k.startsWith("OXIDE_ACCOUNT_") ||
      k === "ENABLED_SERVICES" ||
      k === "IS_TEST_MODE" ||
      k === "ALLOW_RAW_KEYS" ||
      k === "ALLOW_TEST_MODE"
    ) {
      delete process.env[k]
    }
  }
}

// A live-dev (Sepolia) environment with all three operator keys sourced from KMS —
// the production-shaped happy path: no raw keys, not IS_TEST_MODE.
function setDevLiveKmsEnv() {
  clearAccountEnv()
  Object.assign(process.env, {
    ENABLED_SERVICES: "domain,paymaster,bundler",
    IS_TEST_MODE: "false",
    OXIDE_ACCOUNT_CHAIN_ID: "11155111",
    OXIDE_ACCOUNT_REGISTRY: ADDR.registry,
    OXIDE_ACCOUNT_L1_RPC_URL: "https://sepolia.example/rpc",
    OXIDE_ACCOUNT_FACTORY: ADDR.factory,
    OXIDE_ACCOUNT_PAYMASTER: ADDR.paymaster,
    OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN: "arn:aws:kms:us-east-1:0:key/domain",
    OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN: "arn:aws:kms:us-east-1:0:key/paymaster",
    OXIDE_ACCOUNT_BUNDLER_KMS_KEY_ARN: "arn:aws:kms:us-east-1:0:key/bundler",
  })
}

afterEach(() => {
  clearAccountEnv()
  Object.assign(process.env, ORIGINAL_ENV)
})

describe("loadConfig — accepted credentials", () => {
  it("accepts App Attest alone by default, so adding X never loosens an existing tier", () => {
    setDevLiveKmsEnv()
    expect(loadConfig().acceptedCredentials).toEqual(["app-attest"])
    expect(loadConfig().xAuth).toBeUndefined()
  })

  it("loads the X config when the mint service and the accepting credential are both set", () => {
    setDevLiveKmsEnv()
    process.env.ENABLED_SERVICES = "domain,paymaster,bundler,xauth"
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS = "app-attest,x-session"
    process.env.OXIDE_ACCOUNT_X_CLIENT_ID = "cid"
    process.env.OXIDE_ACCOUNT_X_CLIENT_SECRET = "secret"
    process.env.OXIDE_ACCOUNT_X_REDIRECT_URI = "https://wallet.example/auth/x/callback"

    const config = loadConfig()
    expect(config.acceptedCredentials).toEqual(["app-attest", "x-session"])
    expect(config.xAuth?.clientId).toBe("cid")
    // Sized to outlive one onboarding burst plus a retry, not to persist.
    expect(config.xAuth?.sessionTtlSeconds).toBe(900)
  })

  it("refuses accepting x-session without the service that mints it (browsers would only see 401s)", () => {
    setDevLiveKmsEnv()
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS = "app-attest,x-session"
    expect(() => loadConfig()).toThrow(/must be set together/)
  })

  it("refuses minting sessions nothing accepts", () => {
    setDevLiveKmsEnv()
    process.env.ENABLED_SERVICES = "domain,xauth"
    expect(() => loadConfig()).toThrow(/must be set together/)
  })

  it("refuses an unknown credential name", () => {
    setDevLiveKmsEnv()
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS = "app-attest,web-authn"
    expect(() => loadConfig()).toThrow(/unknown credential/)
  })

  it("requires the X client credentials once x-session is accepted", () => {
    setDevLiveKmsEnv()
    process.env.ENABLED_SERVICES = "domain,xauth"
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS = "app-attest,x-session"
    expect(() => loadConfig()).toThrow(/OXIDE_ACCOUNT_X_CLIENT_ID is required/)
  })
})

describe("loadConfig — live-dev a1 stack", () => {
  it("loads the full paymaster+bundler config from a Sepolia KMS environment", () => {
    setDevLiveKmsEnv()
    const config = loadConfig()
    expect(config.chainId).toBe(11155111n)
    expect(config.enabledServices).toEqual(["domain", "paymaster", "bundler"])
    expect(config.IS_TEST_MODE).toBe(false)
    expect(config.paymaster).toBe(ADDR.paymaster)
    expect(config.factory).toBe(ADDR.factory)
    expect(config.paymasterSignerKmsKeyArn).toBe("arn:aws:kms:us-east-1:0:key/paymaster")
    expect(config.paymasterSignerPrivateKey).toBeUndefined()
  })

  it("refuses a raw paymaster signer key outside IS_TEST_MODE without ALLOW_RAW_KEYS", () => {
    setDevLiveKmsEnv()
    delete process.env.OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN
    process.env.OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY = RAW_KEY
    expect(() => loadConfig()).toThrow(/refusing a raw/)
  })

  it("permits the raw key with the explicit ALLOW_RAW_KEYS override", () => {
    setDevLiveKmsEnv()
    delete process.env.OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN
    process.env.OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY = RAW_KEY
    process.env.ALLOW_RAW_KEYS = "true"
    expect(loadConfig().paymasterSignerPrivateKey).toBe(RAW_KEY)
  })

  it("refuses IS_TEST_MODE with OXIDE_ACCOUNT_CHAIN_ID unset (the 31337 default would bypass auth)", () => {
    setDevLiveKmsEnv()
    process.env.IS_TEST_MODE = "true"
    delete process.env.OXIDE_ACCOUNT_CHAIN_ID
    expect(() => loadConfig()).toThrow(/OXIDE_ACCOUNT_CHAIN_ID unset/)
  })

  it("refuses a zero-address operator contract (fails the operator boot loudly)", () => {
    setDevLiveKmsEnv()
    process.env.OXIDE_ACCOUNT_FACTORY = `0x${"0".repeat(40)}`
    expect(() => loadConfig()).toThrow(/non-zero 0x-prefixed 20-byte address/)
  })
})

describe("loadConfig — grant validity windows", () => {
  it("defaults to hours-scale windows that satisfy the deadline margin", () => {
    setDevLiveKmsEnv()
    const config = loadConfig()
    expect(config.paymasterValidityWindowSeconds).toBe(14400)
    expect(config.domainValidityWindowSeconds).toBe(21600)
    expect(config.domainValidityWindowSeconds).toBeGreaterThanOrEqual(
      config.paymasterValidityWindowSeconds + GRANT_DEADLINE_MARGIN_SECONDS,
    )
  })

  it("refuses a domain window that does not outlive the paymaster window by the margin", () => {
    setDevLiveKmsEnv()
    process.env.OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS = "14400"
    process.env.OXIDE_ACCOUNT_PAYMASTER_VALIDITY_WINDOW_SECONDS = "14400"
    expect(() => loadConfig()).toThrow(/must exceed/)
  })

  it("passes exactly at the margin boundary and fails one second under", () => {
    setDevLiveKmsEnv()
    process.env.OXIDE_ACCOUNT_PAYMASTER_VALIDITY_WINDOW_SECONDS = "14400"
    process.env.OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS = String(
      14400 + GRANT_DEADLINE_MARGIN_SECONDS,
    )
    expect(loadConfig().domainValidityWindowSeconds).toBe(14400 + GRANT_DEADLINE_MARGIN_SECONDS)

    process.env.OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS = String(
      14400 + GRANT_DEADLINE_MARGIN_SECONDS - 1,
    )
    expect(() => loadConfig()).toThrow(/must exceed/)
  })

  it("does not enforce the margin on a domain-only deployment (no sponsorship grants exist)", () => {
    setDevLiveKmsEnv()
    process.env.ENABLED_SERVICES = "domain"
    process.env.OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS = "3600"
    process.env.OXIDE_ACCOUNT_PAYMASTER_VALIDITY_WINDOW_SECONDS = "14400"
    expect(loadConfig().domainValidityWindowSeconds).toBe(3600)
  })
})
