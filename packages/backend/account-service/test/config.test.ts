import { afterEach, describe, expect, it } from "vitest"

import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  GOLDEN_TICKET_PROVER_TIP,
  WITHDRAW_PROCESSOR_TIP,
} from "@obsidion/core/constants"
import { REGISTRATION_SWEEP_FEE } from "@oxide/l1-contracts"

import { loadConfig, type ProfileSuppliedConfig } from "../src/config.js"

const ADDR = {
  registry: "0x1111111111111111111111111111111111111111",
  controller: `0x${"44".repeat(20)}`,
}
const KMS_ARN = "arn:aws:kms:us-east-1:0:key/domain"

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
      k === "ALLOW_TEST_MODE"
    ) {
      delete process.env[k]
    }
  }
}

function profileFixture(overrides: Partial<ProfileSuppliedConfig> = {}): ProfileSuppliedConfig {
  return {
    chainId: 11155111n,
    l1RpcUrl: "https://profile.example/rpc",
    registry: ADDR.registry as ProfileSuppliedConfig["registry"],
    ...overrides,
  }
}

const withController = () =>
  profileFixture({ registrationController: ADDR.controller as ProfileSuppliedConfig["registry"] })

// The env half of a live-dev (Sepolia) tier — the production-shaped happy path: no raw keys, not
// IS_TEST_MODE. The chain-bound half comes from profileFixture().
function setDevLiveEnv() {
  clearAccountEnv()
  Object.assign(process.env, {
    ENABLED_SERVICES: "domain",
    IS_TEST_MODE: "false",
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
    expect(loadConfig(profileFixture()).acceptedCredentials).toEqual(["bootstrap-key"])
  })

  it("refuses an unknown credential name", () => {
    setDevLiveEnv()
    process.env.OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS = "app-attest"
    expect(() => loadConfig(profileFixture())).toThrow(/unknown credential/)
  })

  it("refuses an unknown sub-service name — paymaster/bundler/xauth no longer exist", () => {
    setDevLiveEnv()
    process.env.ENABLED_SERVICES = "domain,paymaster"
    expect(() => loadConfig(profileFixture())).toThrow(/unknown sub-service/)
  })
})

describe("loadConfig — registration terms", () => {
  it("defaults the reduced cap to 0 (disabled), so a tier must opt IN to reduced-schedule grants", () => {
    setDevLiveEnv()
    expect(loadConfig(profileFixture()).reducedTermsMax).toBe(0)
  })

  it("takes an explicit cap (env stays ACCOUNT_FREE_WAIVER_MAX for deploy compatibility)", () => {
    setDevLiveEnv()
    process.env.ACCOUNT_FREE_WAIVER_MAX = "500"
    expect(loadConfig(profileFixture()).reducedTermsMax).toBe(500)
  })

  it("leaves terms issuance off when the profile resolves no controller, schedules defaulting to 0", () => {
    setDevLiveEnv()
    const config = loadConfig(profileFixture())
    expect(config.registrationController).toBeUndefined()
    expect(config.registrationFee).toBe(0n)
    expect(config.registrationMin).toBe(0n)
    expect(config.waivedFee).toBe(0n)
    expect(config.waivedMin).toBe(0n)
  })

  it("with a terms contract resolved, requires the standard schedule and parses all four amounts", () => {
    setDevLiveEnv()
    expect(() => loadConfig(withController())).toThrow(/ACCOUNT_REGISTRATION_FEE/)
    process.env.ACCOUNT_REGISTRATION_FEE = "1000000000000000000"
    expect(() => loadConfig(withController())).toThrow(/ACCOUNT_REGISTRATION_MIN/)
    process.env.ACCOUNT_REGISTRATION_MIN = "10000000000000000000"
    process.env.ACCOUNT_WAIVED_REGISTRATION_FEE = "0"
    process.env.ACCOUNT_WAIVED_REGISTRATION_MIN = "0"
    const config = loadConfig(withController())
    expect(config.registrationController).toBe(ADDR.controller)
    expect(config.registrationFee).toBe(1_000_000_000_000_000_000n)
    expect(config.registrationMin).toBe(10_000_000_000_000_000_000n)
    expect(config.waivedFee).toBe(0n)
    expect(config.waivedMin).toBe(0n)
  })

  it("refuses a negative or non-integer amount", () => {
    setDevLiveEnv()
    process.env.ACCOUNT_REGISTRATION_FEE = "-1"
    process.env.ACCOUNT_REGISTRATION_MIN = "10"
    expect(() => loadConfig(withController())).toThrow(/non-negative/)
    process.env.ACCOUNT_REGISTRATION_FEE = "1.5"
    expect(() => loadConfig(withController())).toThrow(/base-10 integer/)
  })
})

describe("loadConfig — the reduced schedule must register", () => {
  function setReducedEnv(fee: string) {
    setDevLiveEnv()
    Object.assign(process.env, {
      ACCOUNT_REGISTRATION_FEE: "10000000000000000000",
      ACCOUNT_REGISTRATION_MIN: "5000000000000000000",
      ACCOUNT_WAIVED_REGISTRATION_FEE: fee,
      ACCOUNT_WAIVED_REGISTRATION_MIN: "0",
      ACCOUNT_FREE_WAIVER_MAX: "500",
    })
  }

  it("defaults the sweep floor to oxide's pinned fee and takes an override", () => {
    setReducedEnv(String(REGISTRATION_SWEEP_FEE))
    expect(loadConfig(withController()).registrationSweepFee).toBe(REGISTRATION_SWEEP_FEE)
    process.env.ACCOUNT_REGISTRATION_SWEEP_FEE = "7"
    expect(loadConfig(withController()).registrationSweepFee).toBe(7n)
  })

  it("refuses a reduced fee of 0 or below the sweep floor once a cap opens the schedule", () => {
    setReducedEnv("0")
    expect(() => loadConfig(withController())).toThrow(
      /ACCOUNT_WAIVED_REGISTRATION_FEE=0 must be above 0/,
    )
    setReducedEnv(String(REGISTRATION_SWEEP_FEE - 1n))
    expect(() => loadConfig(withController())).toThrow(/at least the registration sweep fee/)
    process.env.ACCOUNT_REGISTRATION_SWEEP_FEE = String(REGISTRATION_SWEEP_FEE - 1n)
    expect(loadConfig(withController()).waivedFee).toBe(REGISTRATION_SWEEP_FEE - 1n)
  })

  it("leaves a 0/0 reduced schedule alone while the cap is 0 or terms issuance is off", () => {
    setReducedEnv("0")
    process.env.ACCOUNT_FREE_WAIVER_MAX = "0"
    expect(loadConfig(withController()).waivedFee).toBe(0n)
    process.env.ACCOUNT_FREE_WAIVER_MAX = "500"
    expect(loadConfig(profileFixture()).waivedFee).toBe(0n)
  })
})

describe("loadConfig — golden ticket", () => {
  const SLICE =
    REGISTRATION_SWEEP_FEE +
    GOLDEN_TICKET_BRIDGE_REMAINDER +
    WITHDRAW_PROCESSOR_TIP +
    GOLDEN_TICKET_PROVER_TIP

  function setTicketEnv(threshold: bigint) {
    setDevLiveEnv()
    Object.assign(process.env, {
      ACCOUNT_REGISTRATION_FEE: "10000000000000000000",
      ACCOUNT_REGISTRATION_MIN: "5000000000000000000",
      ACCOUNT_WAIVED_REGISTRATION_FEE: String(REGISTRATION_SWEEP_FEE),
      ACCOUNT_WAIVED_REGISTRATION_MIN: "0",
      ACCOUNT_FREE_WAIVER_MAX: "500",
      ACCOUNT_GOLDEN_TICKET_THRESHOLD: String(threshold),
      ACCOUNT_GOLDEN_TICKET_TOKEN: `0x${"ab".repeat(32)}`,
      ACCOUNT_GOLDEN_TICKET_CLASS_IDS: `0x${"11".repeat(32)},0x${"22".repeat(32)}`,
      ACCOUNT_AZTEC_NODE_URL: "http://localhost:8080",
    })
  }

  it("loads when the threshold clears the slice", () => {
    setTicketEnv(SLICE + 1n)
    const config = loadConfig(withController())
    expect(config.goldenTicket?.threshold).toBe(SLICE + 1n)
  })

  it("refuses a threshold at or below the slice, naming the numbers", () => {
    setTicketEnv(SLICE)
    expect(() => loadConfig(withController())).toThrow(
      new RegExp(
        `ACCOUNT_GOLDEN_TICKET_THRESHOLD=${SLICE} must exceed the registration slice ${SLICE} ` +
          `\\(waived fee ${REGISTRATION_SWEEP_FEE} \\+ waived min 0`,
      ),
    )
    // 1 token, the old sandbox default, is below the 1.61 the sandbox schedule burns.
    setTicketEnv(10n ** 18n)
    expect(() => loadConfig(withController())).toThrow(/must exceed the registration slice/)
  })

  it("refuses tickets without terms issuance or without a reduced cap", () => {
    setTicketEnv(SLICE + 1n)
    expect(() => loadConfig(profileFixture())).toThrow(/golden tickets need terms issuance/)
    process.env.ACCOUNT_FREE_WAIVER_MAX = "0"
    expect(() => loadConfig(withController())).toThrow(/ACCOUNT_FREE_WAIVER_MAX above 0/)
  })

  it("refuses tickets over a reduced schedule that cannot register", () => {
    setTicketEnv(SLICE + 1n)
    process.env.ACCOUNT_WAIVED_REGISTRATION_FEE = "0"
    expect(() => loadConfig(withController())).toThrow(/ACCOUNT_WAIVED_REGISTRATION_FEE=0/)
  })
})

describe("loadConfig — domain signer", () => {
  it("builds a live-dev config off a KMS key and the profile's chain-bound values", () => {
    setDevLiveEnv()
    const config = loadConfig(profileFixture())
    expect(config.chainId).toBe(11155111n)
    expect(config.enabledServices).toEqual(["domain"])
    expect(config.IS_TEST_MODE).toBe(false)
    expect(config.registry).toBe(ADDR.registry)
    expect(config.domainOwnerKmsKeyArn).toBe(KMS_ARN)
    expect(config.domainOwnerPrivateKey).toBeUndefined()
  })

  it("requires exactly one of a raw domainOwner key or a KMS arn", () => {
    setDevLiveEnv()
    delete process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN
    expect(() => loadConfig(profileFixture())).toThrow(/exactly one of/)
  })

  it("the L1 RPC env override wins only when set non-blank; blank falls back to the profile", () => {
    setDevLiveEnv()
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

    process.env.OXIDE_ACCOUNT_L1_RPC_URL = "  https://keyed.example/rpc  "
    expect(loadConfig(profileFixture()).l1RpcUrl).toBe("https://keyed.example/rpc")
  })
})
