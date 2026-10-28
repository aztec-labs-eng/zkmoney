import { afterEach, describe, expect, it } from "vitest"

import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  goldenTicketQuote,
  REGISTRATION_ASK_DEPOSIT_TOTAL,
  WITHDRAW_RELAYER_TIP,
} from "@obsidion/core/constants"
import { REGISTRATION_SWEEP_FEE } from "@oxide/l1-contracts"

import { loadConfig, type ProfileSuppliedConfig } from "../../src/config.js"

const ADDR = {
  registry: "0x1111111111111111111111111111111111111111",
  controller: `0x${"44".repeat(20)}`,
  factory: `0x${"55".repeat(20)}`,
}
const KMS_ARN = "arn:aws:kms:us-east-1:0:key/domain"
const DIRECT_CLASS_ID = `0x${"11".repeat(32)}`
const EMAIL_CLASS_ID = `0x${"22".repeat(32)}`
const PROFILE_L2_TOKEN = `0x${"ab".repeat(32)}`
const PROFILE_NODE_URL = "https://node.profile.example"
// Values an older deployment left in SSM; the loader still puts them in the env.
const STALE_TICKET_ENV = {
  ACCOUNT_GOLDEN_TICKET_TOKEN: `0x${"cd".repeat(32)}`,
  ACCOUNT_AZTEC_NODE_URL: "http://stale-node.example:8080",
}

const ORIGINAL_ENV = { ...process.env }

// Keys loadConfig reads — cleared before each scenario so a dev's shell env can't
// leak into the assertions, and restored afterEach.
function clearAccountEnv() {
  for (const k of Object.keys(process.env)) {
    if (
      k.startsWith("OXIDE_ACCOUNT_") ||
      k.startsWith("ACCOUNT_") ||
      k === "AZTEC_NODE_API_KEY" ||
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
    l2Token: PROFILE_L2_TOKEN,
    nodeUrl: PROFILE_NODE_URL,
    ...overrides,
  }
}

const withController = () =>
  profileFixture({ registrationController: ADDR.controller as ProfileSuppliedConfig["registry"] })
/**
 * What a ticket needs of the profile beyond the token and node every profile carries: terms
 * issuance, the factory the reduced sign predicts against, and the paylink classes the proof
 * commits to.
 */
/** The executor fee the deployment charges each ticket burn: devnext's figure. */
const WITHDRAWAL_FEE = 10n ** 17n

const withTicketProfile = (overrides: Partial<ProfileSuppliedConfig> = {}) =>
  profileFixture({
    registrationController: ADDR.controller as ProfileSuppliedConfig["registry"],
    accountFactory: ADDR.factory as ProfileSuppliedConfig["registry"],
    withdrawalFee: WITHDRAWAL_FEE,
    paylinkDirectClassId: DIRECT_CLASS_ID,
    paylinkEmailClassId: EMAIL_CLASS_ID,
    ...overrides,
  })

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
  it("defaults the earned-tag cap to 0 (disabled), so a tier must opt IN to earned grants", () => {
    setDevLiveEnv()
    expect(loadConfig(profileFixture()).earnedTagMax).toBe(0)
  })

  it("takes an explicit cap (env stays ACCOUNT_FREE_WAIVER_MAX for deploy compatibility)", () => {
    setDevLiveEnv()
    process.env.ACCOUNT_FREE_WAIVER_MAX = "500"
    expect(loadConfig(profileFixture()).earnedTagMax).toBe(500)
  })

  it("leaves terms issuance off when the profile resolves no controller: the standard schedule defaults to 0, no floor applies", () => {
    setDevLiveEnv()
    process.env.ACCOUNT_REGISTRATION_EARNED_FEE = "0"
    const config = loadConfig(profileFixture())
    expect(config.registrationController).toBeUndefined()
    expect(config.registrationFee).toBe(0n)
    expect(config.registrationMin).toBe(0n)
    expect(config.earnedFee).toBe(0n)
    expect(config.earnedMin).toBe(0n)
  })

  it("with a terms contract resolved, requires the standard schedule and parses all four amounts", () => {
    setDevLiveEnv()
    expect(() => loadConfig(withController())).toThrow(/ACCOUNT_REGISTRATION_FEE/)
    process.env.ACCOUNT_REGISTRATION_FEE = "1000000000000000000"
    expect(() => loadConfig(withController())).toThrow(/ACCOUNT_REGISTRATION_MIN/)
    process.env.ACCOUNT_REGISTRATION_MIN = "150000000000000000"
    process.env.ACCOUNT_REGISTRATION_EARNED_FEE = "600000000000000000"
    process.env.ACCOUNT_REGISTRATION_EARNED_MIN = "200000000000000000"
    const config = loadConfig(withController())
    expect(config.registrationController).toBe(ADDR.controller)
    expect(config.registrationFee).toBe(1_000_000_000_000_000_000n)
    expect(config.registrationMin).toBe(150_000_000_000_000_000n)
    expect(config.earnedFee).toBe(600_000_000_000_000_000n)
    expect(config.earnedMin).toBe(200_000_000_000_000_000n)
  })

  it("refuses a standard schedule whose floor outgrew the deposit the wallets ask for", () => {
    setDevLiveEnv()
    const ask = REGISTRATION_ASK_DEPOSIT_TOTAL.standard
    process.env.ACCOUNT_REGISTRATION_FEE = String(REGISTRATION_SWEEP_FEE)
    process.env.ACCOUNT_REGISTRATION_MIN = String(ask - REGISTRATION_SWEEP_FEE + 1n)
    process.env.ACCOUNT_REGISTRATION_EARNED_MIN = "150000000000000000"
    expect(() => loadConfig(withController())).toThrow(
      new RegExp(
        `standard registration floor \\(${
          ask + 1n
        }\\) exceeds .*${ask}.*lower ACCOUNT_REGISTRATION_MIN or ACCOUNT_REGISTRATION_FEE`,
      ),
    )
    process.env.ACCOUNT_REGISTRATION_MIN = String(ask - REGISTRATION_SWEEP_FEE)
    expect(() => loadConfig(withController())).not.toThrow()
  })

  it("refuses an earned schedule whose floor outgrew the deposit an earned tag is asked for", () => {
    setDevLiveEnv()
    const ask = REGISTRATION_ASK_DEPOSIT_TOTAL.earned_tag
    process.env.ACCOUNT_REGISTRATION_FEE = String(REGISTRATION_SWEEP_FEE)
    process.env.ACCOUNT_REGISTRATION_MIN = "150000000000000000"
    process.env.ACCOUNT_REGISTRATION_EARNED_FEE = String(REGISTRATION_SWEEP_FEE)
    process.env.ACCOUNT_REGISTRATION_EARNED_MIN = String(ask - REGISTRATION_SWEEP_FEE + 1n)
    expect(() => loadConfig(withController())).toThrow(
      new RegExp(
        `earned_tag registration floor \\(${
          ask + 1n
        }\\) exceeds .*${ask}.*lower ACCOUNT_REGISTRATION_EARNED_MIN or ACCOUNT_REGISTRATION_EARNED_FEE`,
      ),
    )
    process.env.ACCOUNT_REGISTRATION_EARNED_MIN = String(ask - REGISTRATION_SWEEP_FEE)
    expect(() => loadConfig(withController())).not.toThrow()
  })

  it("requires the reduced minimum too: an earned floor is this deployment's, not a wallet's quote", () => {
    setDevLiveEnv()
    process.env.ACCOUNT_REGISTRATION_FEE = "1000000000000000000"
    process.env.ACCOUNT_REGISTRATION_MIN = "150000000000000000"
    expect(() => loadConfig(withController())).toThrow(/ACCOUNT_REGISTRATION_EARNED_MIN/)
    process.env.ACCOUNT_REGISTRATION_EARNED_MIN = "150000000000000000"
    const config = loadConfig(withController())
    expect(config.earnedFee).toBe(REGISTRATION_SWEEP_FEE)
    expect(config.earnedMin).toBe(150_000_000_000_000_000n)
  })

  it("rejects a zero minimum on either schedule: the signer would refuse those terms", () => {
    setDevLiveEnv()
    process.env.ACCOUNT_REGISTRATION_EARNED_MIN = "150000000000000000"
    process.env.ACCOUNT_REGISTRATION_FEE = String(REGISTRATION_SWEEP_FEE)
    process.env.ACCOUNT_REGISTRATION_MIN = "0"
    expect(() => loadConfig(withController())).toThrow(
      /standard registration minimum \(0\) must be positive.*raise ACCOUNT_REGISTRATION_MIN/,
    )
    process.env.ACCOUNT_REGISTRATION_MIN = "150000000000000000"
    process.env.ACCOUNT_REGISTRATION_EARNED_MIN = "0"
    expect(() => loadConfig(withController())).toThrow(
      /earned_tag registration minimum \(0\) must be positive.*raise ACCOUNT_REGISTRATION_EARNED_MIN/,
    )
  })

  it("refuses a reduced fee below the sweep fee: an earned tag on it could never register", () => {
    setDevLiveEnv()
    process.env.ACCOUNT_REGISTRATION_FEE = "1000000000000000000"
    process.env.ACCOUNT_REGISTRATION_MIN = "150000000000000000"
    process.env.ACCOUNT_REGISTRATION_EARNED_MIN = "150000000000000000"
    process.env.ACCOUNT_REGISTRATION_EARNED_FEE = "0"
    expect(() => loadConfig(withController())).toThrow(
      /earned_tag registration fee \(0\) is below the sweep fee.*raise ACCOUNT_REGISTRATION_EARNED_FEE/,
    )
    process.env.ACCOUNT_REGISTRATION_EARNED_FEE = String(REGISTRATION_SWEEP_FEE - 1n)
    expect(() => loadConfig(withController())).toThrow(/raise ACCOUNT_REGISTRATION_EARNED_FEE/)
    process.env.ACCOUNT_REGISTRATION_EARNED_FEE = String(REGISTRATION_SWEEP_FEE)
    expect(loadConfig(withController()).earnedFee).toBe(REGISTRATION_SWEEP_FEE)
  })

  it("validates against the deployed sweep fee when the deployment's differs from the SDK's", () => {
    setDevLiveEnv()
    const deployedSweepFee = 100_000_000_000_000_000n
    process.env.ACCOUNT_REGISTRATION_FEE = "1000000000000000000"
    process.env.ACCOUNT_REGISTRATION_MIN = "150000000000000000"
    process.env.ACCOUNT_REGISTRATION_SWEEP_FEE = String(deployedSweepFee)
    process.env.ACCOUNT_REGISTRATION_EARNED_MIN = "150000000000000000"
    const config = loadConfig(withController())
    expect(config.registrationSweepFee).toBe(deployedSweepFee)
    expect(config.earnedFee).toBe(deployedSweepFee)
    process.env.ACCOUNT_REGISTRATION_EARNED_FEE = String(deployedSweepFee)
    expect(loadConfig(withController()).earnedFee).toBe(deployedSweepFee)
    process.env.ACCOUNT_REGISTRATION_EARNED_FEE = String(deployedSweepFee - 1n)
    expect(() => loadConfig(withController())).toThrow(/raise ACCOUNT_REGISTRATION_EARNED_FEE/)
  })

  it("refuses a standard fee below the sweep fee for the same reason", () => {
    setDevLiveEnv()
    process.env.ACCOUNT_REGISTRATION_FEE = String(REGISTRATION_SWEEP_FEE - 1n)
    process.env.ACCOUNT_REGISTRATION_MIN = "150000000000000000"
    process.env.ACCOUNT_REGISTRATION_EARNED_MIN = "150000000000000000"
    expect(() => loadConfig(withController())).toThrow(
      /standard registration fee \(.*\) is below the sweep fee.*raise ACCOUNT_REGISTRATION_FEE/,
    )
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

describe("loadConfig — the ticket schedule must register", () => {
  const TICKET_ENV = {
    ACCOUNT_REGISTRATION_FEE: "4250000000000000000",
    ACCOUNT_REGISTRATION_MIN: "150000000000000000",
    ACCOUNT_REGISTRATION_EARNED_MIN: "150000000000000000",
    ACCOUNT_FREE_WAIVER_MAX: "500",
    ACCOUNT_GOLDEN_TICKET_THRESHOLD: "3000000000000000000",
  }
  function setTicketFeeEnv(fee: string) {
    setDevLiveEnv()
    Object.assign(process.env, TICKET_ENV, { ACCOUNT_GOLDEN_TICKET_FEE: fee })
  }

  it("defaults the ticket schedule to the sweep fee and no minimum, and takes overrides", () => {
    setDevLiveEnv()
    Object.assign(process.env, TICKET_ENV)
    const config = loadConfig(withTicketProfile())
    expect(config.ticketFee).toBe(REGISTRATION_SWEEP_FEE)
    expect(config.ticketMin).toBe(0n)
    process.env.ACCOUNT_REGISTRATION_SWEEP_FEE = "7"
    process.env.ACCOUNT_GOLDEN_TICKET_MIN = "3"
    const overridden = loadConfig(withTicketProfile())
    expect(overridden.ticketFee).toBe(7n)
    expect(overridden.ticketMin).toBe(3n)
  })

  it("refuses a ticket fee of 0 or below the sweep floor once tickets are accepted", () => {
    setTicketFeeEnv("0")
    expect(() => loadConfig(withTicketProfile())).toThrow(
      /ACCOUNT_GOLDEN_TICKET_FEE=0 must be above 0/,
    )
    setTicketFeeEnv(String(REGISTRATION_SWEEP_FEE - 1n))
    expect(() => loadConfig(withTicketProfile())).toThrow(/at least the registration sweep fee/)
    process.env.ACCOUNT_REGISTRATION_SWEEP_FEE = String(REGISTRATION_SWEEP_FEE - 1n)
    expect(loadConfig(withTicketProfile()).ticketFee).toBe(REGISTRATION_SWEEP_FEE - 1n)
  })

  it("leaves a ticket fee of 0 alone while tickets are not accepted", () => {
    setDevLiveEnv()
    Object.assign(process.env, {
      ACCOUNT_REGISTRATION_FEE: "4250000000000000000",
      ACCOUNT_REGISTRATION_MIN: "150000000000000000",
      ACCOUNT_REGISTRATION_EARNED_MIN: "150000000000000000",
      ACCOUNT_GOLDEN_TICKET_FEE: "0",
    })
    expect(loadConfig(withController()).ticketFee).toBe(0n)
    expect(loadConfig(profileFixture()).ticketFee).toBe(0n)
  })
})

describe("loadConfig — golden ticket", () => {
  // Boot prices the burn with no prover tip; with no minimum that is the fee, the bridge remainder,
  // the executor's fee and the relayer tip.
  const SLICE = goldenTicketQuote(
    { fee: REGISTRATION_SWEEP_FEE, min: 0n },
    {
      bridgeRemainder: GOLDEN_TICKET_BRIDGE_REMAINDER,
      withdrawalFee: WITHDRAWAL_FEE,
      relayerTip: WITHDRAW_RELAYER_TIP,
      proverTip: 0n,
    },
  ).burn
  expect(SLICE).toBe(
    REGISTRATION_SWEEP_FEE + GOLDEN_TICKET_BRIDGE_REMAINDER + WITHDRAWAL_FEE + WITHDRAW_RELAYER_TIP,
  )

  function setTicketEnv(threshold: bigint) {
    setDevLiveEnv()
    Object.assign(process.env, {
      ACCOUNT_REGISTRATION_FEE: "4250000000000000000",
      ACCOUNT_REGISTRATION_MIN: "150000000000000000",
      ACCOUNT_REGISTRATION_EARNED_MIN: "150000000000000000",
      ACCOUNT_FREE_WAIVER_MAX: "500",
      ACCOUNT_GOLDEN_TICKET_THRESHOLD: String(threshold),
    })
  }

  it("loads when the threshold clears the slice", () => {
    setTicketEnv(SLICE + 1n)
    const config = loadConfig(withTicketProfile())
    expect(config.goldenTicket?.threshold).toBe(SLICE + 1n)
  })

  it("verifies against the profile's paylink class ids, direct then email", () => {
    setTicketEnv(SLICE + 1n)
    expect(loadConfig(withTicketProfile()).goldenTicket?.classIds).toEqual([
      DIRECT_CLASS_ID,
      EMAIL_CLASS_ID,
    ])
  })

  it("ignores a stale ACCOUNT_GOLDEN_TICKET_CLASS_IDS, enabled or not", () => {
    setTicketEnv(SLICE + 1n)
    process.env.ACCOUNT_GOLDEN_TICKET_CLASS_IDS = `0x${"33".repeat(32)},0x${"44".repeat(32)}`
    expect(loadConfig(withTicketProfile()).goldenTicket?.classIds).toEqual([
      DIRECT_CLASS_ID,
      EMAIL_CLASS_ID,
    ])
    delete process.env.ACCOUNT_GOLDEN_TICKET_THRESHOLD
    expect(loadConfig(withTicketProfile()).goldenTicket).toBeUndefined()
  })

  it("takes the token and node from the profile, ignoring stale env values", () => {
    setTicketEnv(SLICE + 1n)
    Object.assign(process.env, STALE_TICKET_ENV)
    const ticket = loadConfig(withTicketProfile()).goldenTicket
    expect(ticket?.token).toBe(PROFILE_L2_TOKEN)
    expect(ticket?.nodeUrl).toBe(PROFILE_NODE_URL)
  })

  it.each([
    ["unset", undefined],
    ["blank", "  "],
  ])(
    "stays off with the threshold %s, whatever stale token and node values say",
    (_label, value) => {
      setTicketEnv(SLICE + 1n)
      Object.assign(process.env, STALE_TICKET_ENV)
      if (value === undefined) delete process.env.ACCOUNT_GOLDEN_TICKET_THRESHOLD
      else process.env.ACCOUNT_GOLDEN_TICKET_THRESHOLD = value
      process.env.ACCOUNT_GOLDEN_TICKET_PAUSED = "1"
      // Off means no ticket boot guard runs either: no class ids, factory or controller needed.
      expect(loadConfig(profileFixture()).goldenTicket).toBeUndefined()
    },
  )

  it.each([
    ["a zero l2Token", { l2Token: `0x${"0".repeat(64)}` }, /non-zero 0x 32-byte l2Token/],
    ["a malformed l2Token", { l2Token: "0x1234" }, /non-zero 0x 32-byte l2Token/],
    ["a blank l2Token", { l2Token: "" }, /non-zero 0x 32-byte l2Token/],
    ["no nodeUrl", { nodeUrl: "" }, /need a nodeUrl in the selected config profile version/],
  ])("refuses tickets when the deployment has %s, paused or not", (_label, overrides, pattern) => {
    setTicketEnv(SLICE + 1n)
    Object.assign(process.env, STALE_TICKET_ENV)
    expect(() => loadConfig(withTicketProfile(overrides))).toThrow(pattern)
    process.env.ACCOUNT_GOLDEN_TICKET_PAUSED = "1"
    expect(() => loadConfig(withTicketProfile(overrides))).toThrow(pattern)
  })

  it("refuses a malformed threshold", () => {
    setTicketEnv(SLICE + 1n)
    process.env.ACCOUNT_GOLDEN_TICKET_THRESHOLD = "3e18"
    expect(() => loadConfig(withTicketProfile())).toThrow(
      /ACCOUNT_GOLDEN_TICKET_THRESHOLD must be a base-10 integer/,
    )
  })

  it.each([
    ["no paylinkDirect entry", { paylinkDirectClassId: undefined }, /for paylinkDirect in/],
    ["no paylinkEmail entry", { paylinkEmailClassId: undefined }, /for paylinkEmail in/],
    [
      "neither entry",
      { paylinkDirectClassId: undefined, paylinkEmailClassId: undefined },
      /for paylinkDirect and paylinkEmail in/,
    ],
    ["a malformed paylinkDirect class id", { paylinkDirectClassId: "0x1234" }, /paylinkDirect/],
    [
      "a malformed paylinkEmail class id",
      { paylinkEmailClassId: `${EMAIL_CLASS_ID}00` },
      /paylinkEmail/,
    ],
  ])("refuses tickets when the profile version has %s", (_label, overrides, pattern) => {
    setTicketEnv(SLICE + 1n)
    expect(() => loadConfig(withTicketProfile(overrides))).toThrow(pattern)
    // Pausing keeps the boot guards.
    process.env.ACCOUNT_GOLDEN_TICKET_PAUSED = "1"
    expect(() => loadConfig(withTicketProfile(overrides))).toThrow(pattern)
  })

  it("needs no paylink class ids while tickets are off", () => {
    setDevLiveEnv()
    Object.assign(process.env, {
      ACCOUNT_REGISTRATION_FEE: "4250000000000000000",
      ACCOUNT_REGISTRATION_MIN: "150000000000000000",
      ACCOUNT_REGISTRATION_EARNED_MIN: "150000000000000000",
    })
    const config = loadConfig(
      withTicketProfile({ paylinkDirectClassId: undefined, paylinkEmailClassId: undefined }),
    )
    expect(config.goldenTicket).toBeUndefined()
  })

  it("loads the shared node gateway key at configuration time", () => {
    setTicketEnv(SLICE + 1n)
    expect(loadConfig(withTicketProfile()).goldenTicket?.nodeApiKey).toBeUndefined()
    process.env.AZTEC_NODE_API_KEY = "  ticket-test-key  "
    expect(loadConfig(withTicketProfile()).goldenTicket?.nodeApiKey).toBe("ticket-test-key")
    process.env.AZTEC_NODE_API_KEY = "   "
    expect(loadConfig(withTicketProfile()).goldenTicket?.nodeApiKey).toBeUndefined()
  })

  it("reads ACCOUNT_GOLDEN_TICKET_PAUSED and keeps the boot guards while paused", () => {
    setTicketEnv(SLICE + 1n)
    expect(loadConfig(withTicketProfile()).goldenTicket?.paused).toBe(false)
    process.env.ACCOUNT_GOLDEN_TICKET_PAUSED = "1"
    expect(loadConfig(withTicketProfile()).goldenTicket?.paused).toBe(true)
    process.env.ACCOUNT_GOLDEN_TICKET_PAUSED = "true"
    expect(loadConfig(withTicketProfile()).goldenTicket?.paused).toBe(true)
    process.env.ACCOUNT_GOLDEN_TICKET_PAUSED = "0"
    expect(loadConfig(withTicketProfile()).goldenTicket?.paused).toBe(false)
    setTicketEnv(SLICE)
    process.env.ACCOUNT_GOLDEN_TICKET_PAUSED = "1"
    expect(() => loadConfig(withTicketProfile())).toThrow(/must exceed the registration burn/)
  })

  it("refuses a threshold at or below the slice, naming the numbers", () => {
    setTicketEnv(SLICE)
    expect(() => loadConfig(withTicketProfile())).toThrow(
      new RegExp(
        `ACCOUNT_GOLDEN_TICKET_THRESHOLD=${SLICE} must exceed the registration burn ${SLICE} ` +
          `\\(ticket fee ${REGISTRATION_SWEEP_FEE}, ticket min 0`,
      ),
    )
    // Half a token is below the 0.71 the ticket schedule burns.
    setTicketEnv(5n * 10n ** 17n)
    expect(() => loadConfig(withTicketProfile())).toThrow(/must exceed the registration burn/)
  })

  it("refuses tickets without terms issuance or without a reduced cap", () => {
    setTicketEnv(SLICE + 1n)
    expect(() => loadConfig(withTicketProfile({ registrationController: undefined }))).toThrow(
      /golden tickets need terms issuance/,
    )
    process.env.ACCOUNT_FREE_WAIVER_MAX = "0"
    expect(() => loadConfig(withTicketProfile())).toThrow(/ACCOUNT_FREE_WAIVER_MAX above 0/)
  })

  it("refuses tickets without the executor fee every ticket burn pays", () => {
    setTicketEnv(SLICE + 1n)
    expect(() => loadConfig(withTicketProfile({ withdrawalFee: undefined }))).toThrow(
      /golden tickets need the deployment executor's withdrawal fee/,
    )
    delete process.env.ACCOUNT_GOLDEN_TICKET_THRESHOLD
    expect(loadConfig(withTicketProfile({ withdrawalFee: undefined })).goldenTicket).toBeUndefined()
  })

  it("refuses tickets without the account factory the reduced sign predicts against", () => {
    setTicketEnv(SLICE + 1n)
    expect(() => loadConfig(withTicketProfile({ accountFactory: undefined }))).toThrow(
      /golden tickets need an accountFactory/,
    )
    expect(loadConfig(withTicketProfile()).accountFactory).toBe(ADDR.factory)
    // Without tickets the factory stays optional, as it is for every other route.
    delete process.env.ACCOUNT_GOLDEN_TICKET_THRESHOLD
    expect(loadConfig(withController()).goldenTicket).toBeUndefined()
  })

  it("reads the root window as a non-negative safe integer, 200 by default, and nothing else", () => {
    setTicketEnv(SLICE + 1n)
    expect(loadConfig(withTicketProfile()).goldenTicket?.rootWindowBlocks).toBe(200)
    process.env.ACCOUNT_GOLDEN_TICKET_ROOT_WINDOW = "0"
    expect(loadConfig(withTicketProfile()).goldenTicket?.rootWindowBlocks).toBe(0)
    process.env.ACCOUNT_GOLDEN_TICKET_ROOT_WINDOW = " 7 "
    expect(loadConfig(withTicketProfile()).goldenTicket?.rootWindowBlocks).toBe(7)
    for (const bad of ["nonsense", "-1", "2.5", "200garbage", "1e3", "0x10"]) {
      process.env.ACCOUNT_GOLDEN_TICKET_ROOT_WINDOW = bad
      expect(() => loadConfig(withTicketProfile())).toThrow(
        /ACCOUNT_GOLDEN_TICKET_ROOT_WINDOW must be a base-10 non-negative integer/,
      )
    }
    process.env.ACCOUNT_GOLDEN_TICKET_ROOT_WINDOW = "99999999999999999999"
    expect(() => loadConfig(withTicketProfile())).toThrow(
      /ACCOUNT_GOLDEN_TICKET_ROOT_WINDOW is too large/,
    )
  })

  it("refuses tickets over a ticket schedule that cannot register", () => {
    setTicketEnv(SLICE + 1n)
    process.env.ACCOUNT_GOLDEN_TICKET_FEE = "0"
    expect(() => loadConfig(withTicketProfile())).toThrow(/ACCOUNT_GOLDEN_TICKET_FEE=0/)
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
