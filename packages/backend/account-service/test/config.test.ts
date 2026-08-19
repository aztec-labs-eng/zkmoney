import { afterEach, describe, expect, it } from "vitest"

import { loadConfig, type ProfileSuppliedConfig } from "../src/config.js"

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
      k.startsWith("ACCOUNT_") ||
      k === "ENABLED_SERVICES" ||
      k === "IS_TEST_MODE" ||
      k === "ALLOW_RAW_KEYS" ||
      k === "ALLOW_TEST_MODE" ||
      k === "ALLOW_QUOTA_DISABLED"
    ) {
      delete process.env[k]
    }
  }
}

// The values the profile supplies, per scenario: a live-dev (Sepolia) shape by default.
function profileFixture(overrides: Partial<ProfileSuppliedConfig> = {}): ProfileSuppliedConfig {
  return {
    chainId: 11155111n,
    l1RpcUrl: "https://profile.example/rpc",
    registry: ADDR.registry as ProfileSuppliedConfig["registry"],
    factory: ADDR.factory as ProfileSuppliedConfig["factory"],
    ensDomain: "oxidestaging.eth",
    ...overrides,
  }
}

// The env half of a production-shaped Pimlico tier: no raw keys, no funded EOAs, not IS_TEST_MODE.
function setDevLivePimlicoEnv() {
  clearAccountEnv()
  Object.assign(process.env, {
    ENABLED_SERVICES: "domain,paymaster,bundler",
    IS_TEST_MODE: "false",
    OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN: "arn:aws:kms:us-east-1:0:key/domain",
    OXIDE_ACCOUNT_PIMLICO_API_KEY: "pim_test_key",
    ACCOUNT_RATE_LIMIT_PEPPER: "test-pepper",
  })
}

afterEach(() => {
  clearAccountEnv()
  Object.assign(process.env, ORIGINAL_ENV)
})

describe("loadConfig — accepted credentials", () => {
  it("accepts App Attest alone by default, so adding X never loosens an existing tier", () => {
    setDevLivePimlicoEnv()
    expect(loadConfig(profileFixture()).acceptedCredentials).toEqual(["app-attest"])
    expect(loadConfig(profileFixture()).xAuth).toBeUndefined()
  })

  it("loads the X config when the mint service and the accepting credential are both set", () => {
    setDevLivePimlicoEnv()
    process.env.ENABLED_SERVICES = "domain,paymaster,bundler,xauth"
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS = "app-attest,x-session"
    process.env.OXIDE_ACCOUNT_X_CLIENT_ID = "cid"
    process.env.OXIDE_ACCOUNT_X_CLIENT_SECRET = "secret"
    process.env.OXIDE_ACCOUNT_X_REDIRECT_URI = "https://wallet.example/auth/x/callback"

    const config = loadConfig(profileFixture())
    expect(config.acceptedCredentials).toEqual(["app-attest", "x-session"])
    expect(config.xAuth?.clientId).toBe("cid")
    // Sized to outlive one onboarding burst plus a retry, not to persist.
    expect(config.xAuth?.sessionTtlSeconds).toBe(900)
    // The Sybil price defaults ON; a tier opts out with 0, not in.
    expect(config.xAuth?.minAccountAgeDays).toBe(365)
    expect(config.ensDomain).toBe("oxidestaging.eth")

    process.env.OXIDE_ACCOUNT_X_MIN_ACCOUNT_AGE_DAYS = "0"
    expect(loadConfig(profileFixture()).xAuth?.minAccountAgeDays).toBe(0)
    process.env.OXIDE_ACCOUNT_X_MIN_ACCOUNT_AGE_DAYS = "-1"
    expect(() => loadConfig(profileFixture())).toThrow(/non-negative/)
  })

  it("refuses xauth when the profile's ensDomain is blank — the binding is minted into the session", () => {
    setDevLivePimlicoEnv()
    process.env.ENABLED_SERVICES = "domain,paymaster,bundler,xauth"
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS = "app-attest,x-session"
    process.env.OXIDE_ACCOUNT_X_CLIENT_ID = "cid"
    process.env.OXIDE_ACCOUNT_X_CLIENT_SECRET = "secret"
    process.env.OXIDE_ACCOUNT_X_REDIRECT_URI = "https://wallet.example/auth/x/callback"
    expect(() => loadConfig(profileFixture({ ensDomain: "  " }))).toThrow(/ensDomain/)
  })

  it("refuses accepting x-session without the service that mints it (browsers would only see 401s)", () => {
    setDevLivePimlicoEnv()
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS = "app-attest,x-session"
    expect(() => loadConfig(profileFixture())).toThrow(/must be set together/)
  })

  it("refuses minting sessions nothing accepts", () => {
    setDevLivePimlicoEnv()
    process.env.ENABLED_SERVICES = "domain,xauth"
    expect(() => loadConfig(profileFixture())).toThrow(/must be set together/)
  })

  it("refuses an unknown credential name", () => {
    setDevLivePimlicoEnv()
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS = "app-attest,web-authn"
    expect(() => loadConfig(profileFixture())).toThrow(/unknown credential/)
  })

  it("requires the X client credentials once x-session is accepted", () => {
    setDevLivePimlicoEnv()
    process.env.ENABLED_SERVICES = "domain,xauth"
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS = "app-attest,x-session"
    expect(() => loadConfig(profileFixture())).toThrow(/OXIDE_ACCOUNT_X_CLIENT_ID is required/)
  })
})

describe("loadConfig — live-dev a1 stack", () => {
  it("builds the Pimlico config (URL keyed by chain + api key) from a Sepolia profile", () => {
    setDevLivePimlicoEnv()
    const config = loadConfig(profileFixture())
    expect(config.chainId).toBe(11155111n)
    expect(config.enabledServices).toEqual(["domain", "paymaster", "bundler"])
    expect(config.IS_TEST_MODE).toBe(false)
    expect(config.factory).toBe(ADDR.factory)
    expect(config.registry).toBe(ADDR.registry)
    expect(config.pimlico?.url).toBe("https://api.pimlico.io/v2/11155111/rpc?apikey=pim_test_key")
    expect(config.pimlico?.sponsorshipPolicyId).toBeUndefined()
    // Pimlico mode needs no self-mode keys or paymaster.
    expect(config.paymaster).toBeUndefined()
    expect(config.paymasterSignerPrivateKey).toBeUndefined()
    expect(config.bundlerPrivateKey).toBeUndefined()
  })

  it("carries the sponsorship policy id when set", () => {
    setDevLivePimlicoEnv()
    process.env.OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID = "sp_test_policy"
    expect(loadConfig(profileFixture()).pimlico?.sponsorshipPolicyId).toBe("sp_test_policy")
  })

  it("without the Pimlico key, self mode requires the paymaster + raw signer keys", () => {
    setDevLivePimlicoEnv()
    delete process.env.OXIDE_ACCOUNT_PIMLICO_API_KEY
    expect(() => loadConfig(profileFixture())).toThrow(/OXIDE_ACCOUNT_PAYMASTER/)
  })

  it("refuses a raw self-mode key outside IS_TEST_MODE without ALLOW_RAW_KEYS", () => {
    setDevLivePimlicoEnv()
    delete process.env.OXIDE_ACCOUNT_PIMLICO_API_KEY
    process.env.OXIDE_ACCOUNT_PAYMASTER = ADDR.paymaster
    process.env.OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY = RAW_KEY
    process.env.OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY = RAW_KEY
    expect(() => loadConfig(profileFixture())).toThrow(/refusing a raw/)
  })

  it("permits the raw self-mode keys with the explicit ALLOW_RAW_KEYS override", () => {
    setDevLivePimlicoEnv()
    delete process.env.OXIDE_ACCOUNT_PIMLICO_API_KEY
    process.env.OXIDE_ACCOUNT_PAYMASTER = ADDR.paymaster
    process.env.OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY = RAW_KEY
    process.env.OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY = RAW_KEY
    process.env.ALLOW_RAW_KEYS = "true"
    const config = loadConfig(profileFixture())
    expect(config.pimlico).toBeUndefined()
    expect(config.paymaster).toBe(ADDR.paymaster)
    expect(config.paymasterSignerPrivateKey).toBe(RAW_KEY)
    expect(config.bundlerPrivateKey).toBe(RAW_KEY)
  })

  it("the L1 RPC env override wins only when set non-blank; blank falls back to the profile", () => {
    setDevLivePimlicoEnv()
    expect(loadConfig(profileFixture()).l1RpcUrl).toBe("https://profile.example/rpc")
    expect(loadConfig(profileFixture()).l1RpcSource).toBe("profile")

    process.env.OXIDE_ACCOUNT_L1_RPC_URL = ""
    expect(loadConfig(profileFixture()).l1RpcUrl).toBe("https://profile.example/rpc")
    expect(loadConfig(profileFixture()).l1RpcSource).toBe("profile")

    // A deploy pipeline that writes every allowlisted key writes "" for unset ones; whitespace is
    // the same non-value.
    process.env.OXIDE_ACCOUNT_L1_RPC_URL = "   "
    expect(loadConfig(profileFixture()).l1RpcUrl).toBe("https://profile.example/rpc")

    process.env.OXIDE_ACCOUNT_L1_RPC_URL = "https://keyed.example/rpc"
    expect(loadConfig(profileFixture()).l1RpcUrl).toBe("https://keyed.example/rpc")
    expect(loadConfig(profileFixture()).l1RpcSource).toBe("env")

    // Whitespace around real content is trimmed off, not treated as unset.
    process.env.OXIDE_ACCOUNT_L1_RPC_URL = "  https://keyed.example/rpc  "
    expect(loadConfig(profileFixture()).l1RpcUrl).toBe("https://keyed.example/rpc")
  })
})

describe("loadConfig — sponsorship quota", () => {
  it("defaults to 5 sponsored ops per 24h, so an operator who sets nothing is still bounded", () => {
    setDevLivePimlicoEnv()
    const config = loadConfig(profileFixture())
    expect(config.sponsorshipQuotaMax).toBe(5)
    expect(config.sponsorshipQuotaWindowSeconds).toBe(86_400)
  })

  it("takes explicit values", () => {
    setDevLivePimlicoEnv()
    process.env.ACCOUNT_SPONSORSHIP_QUOTA_MAX = "12"
    process.env.ACCOUNT_SPONSORSHIP_QUOTA_WINDOW_SECONDS = "3600"
    const config = loadConfig(profileFixture())
    expect(config.sponsorshipQuotaMax).toBe(12)
    expect(config.sponsorshipQuotaWindowSeconds).toBe(3600)
  })

  it("refuses max=0 on a live chain without an explicit override", () => {
    setDevLivePimlicoEnv()
    process.env.ACCOUNT_SPONSORSHIP_QUOTA_MAX = "0"
    expect(() => loadConfig(profileFixture())).toThrow(/ALLOW_QUOTA_DISABLED/)
  })

  it("allows max=0 under an explicit override", () => {
    setDevLivePimlicoEnv()
    process.env.ACCOUNT_SPONSORSHIP_QUOTA_MAX = "0"
    process.env.ALLOW_QUOTA_DISABLED = "true"
    expect(loadConfig(profileFixture()).sponsorshipQuotaMax).toBe(0)
  })

  it("allows max=0 on a local dev chain, where there is nothing to drain", () => {
    setDevLivePimlicoEnv()
    process.env.ACCOUNT_SPONSORSHIP_QUOTA_MAX = "0"
    expect(loadConfig(profileFixture({ chainId: 31337n })).sponsorshipQuotaMax).toBe(0)
  })

  it("refuses a negative or non-numeric max rather than reading it as unlimited", () => {
    setDevLivePimlicoEnv()
    process.env.ACCOUNT_SPONSORSHIP_QUOTA_MAX = "-1"
    expect(() => loadConfig(profileFixture())).toThrow(/non-negative integer/)
    process.env.ACCOUNT_SPONSORSHIP_QUOTA_MAX = "many"
    expect(() => loadConfig(profileFixture())).toThrow(/non-negative integer/)
  })

  it("refuses a zero window, which would collapse the quota outside the guarded disable path", () => {
    setDevLivePimlicoEnv()
    process.env.ACCOUNT_SPONSORSHIP_QUOTA_WINDOW_SECONDS = "0"
    expect(() => loadConfig(profileFixture())).toThrow(/positive integer/)
  })
})
