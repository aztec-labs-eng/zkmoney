import { describe, expect, it } from "vitest"
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  goldenTicketQuote,
  WITHDRAW_RELAYER_TIP,
} from "@obsidion/core/constants"
import {
  SANDBOX_GOLDEN_TICKET_THRESHOLD,
  accountServiceSandboxEnv,
  envFile,
} from "../scripts/sandboxEnvFiles.js"

describe("envFile", () => {
  it("serializes KEY=value lines and drops empty values", () => {
    expect(envFile({ A: "1", B: "", C: undefined, D: "x" })).toBe("A=1\nD=x\n")
  })
})

describe("accountServiceSandboxEnv", () => {
  const values = {
    port: "5060",
    configServiceBaseUrl: "http://localhost:8083",
    l1RpcUrl: "http://localhost:8545",
    domainOwnerPrivateKey: "0x" + "1".repeat(64),
  }

  it("boots from the local sandbox profile — the triple, not addresses", () => {
    const env = accountServiceSandboxEnv(values)

    expect(env.CONFIG_PROFILE_URL).toBe("http://localhost:8083/profiles/sandbox.json")
    expect(env.CONFIG_EXPECTED_PROFILE_ID).toBe("sandbox")
    expect(env.NETWORK).toBe("sandbox")
    expect(env.ENABLED_SERVICES).toBe("domain")
  })

  it("writes none of the retired address vars", () => {
    const keys = Object.keys(accountServiceSandboxEnv(values))

    for (const retired of [
      "OXIDE_ACCOUNT_CHAIN_ID",
      "OXIDE_ACCOUNT_REGISTRY",
      "OXIDE_REGISTRATION_CONTROLLER",
    ]) {
      expect(keys).not.toContain(retired)
    }
  })

  it("keeps the surviving env surface: the domain-owner key and the L1 RPC override", () => {
    const env = accountServiceSandboxEnv(values)

    expect(env.OXIDE_ACCOUNT_L1_RPC_URL).toBe(values.l1RpcUrl)
    expect(env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY).toBe(values.domainOwnerPrivateKey)
    expect(env.IS_TEST_MODE).toBe("true")
    expect(env.PORT).toBe("5060")
  })

  const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
  const terms = (earnedMin: bigint) => ({
    min: dai(3.9),
    fee: dai(5.5),
    ask: REGISTRATION_ASK_DEPOSIT_TOTAL.standard,
    earnedMin,
    sweepFee: dai(0.5),
    earnedAsk: REGISTRATION_ASK_DEPOSIT_TOTAL.earned_tag,
  })

  it("writes both schedules only when the manifest carries a controller", () => {
    expect(accountServiceSandboxEnv(values)).not.toHaveProperty("ACCOUNT_REGISTRATION_MIN")

    const env = accountServiceSandboxEnv({ ...values, registrationTerms: terms(dai(4.4)) })
    expect(env.ACCOUNT_REGISTRATION_MIN).toBe(String(dai(3.9)))
    expect(env.ACCOUNT_REGISTRATION_FEE).toBe(String(dai(5.5)))
    // Both earned amounts come from the deployment, never from what a wallet asks for.
    expect(env.ACCOUNT_REGISTRATION_EARNED_MIN).toBe(String(dai(4.4)))
    expect(env.ACCOUNT_REGISTRATION_EARNED_FEE).toBe(String(dai(0.5)))
    expect(env.ACCOUNT_REGISTRATION_SWEEP_FEE).toBe(String(dai(0.5)))
    expect(env.ACCOUNT_FREE_WAIVER_MAX).toBe("500")
  })

  it("defaults the ticket threshold above the burn the sandbox schedule needs", () => {
    const sandboxSweepFee = 500_000_000_000_000_000n
    const { burn } = goldenTicketQuote(
      { fee: sandboxSweepFee, min: 0n },
      {
        bridgeRemainder: GOLDEN_TICKET_BRIDGE_REMAINDER,
        // The devnext figure, which OXIDE_SANDBOX_WITHDRAWAL_FEE can charge.
        withdrawalFee: 100_000_000_000_000_000n,
        relayerTip: WITHDRAW_RELAYER_TIP,
        proverTip: 0n,
      },
    )
    expect(BigInt(SANDBOX_GOLDEN_TICKET_THRESHOLD)).toBeGreaterThan(burn)
  })

  it("writes the ticket schedule beside the earned one: the sweep fee and no minimum", () => {
    const env = accountServiceSandboxEnv({ ...values, registrationTerms: terms(dai(4.4)) })
    expect(env.ACCOUNT_GOLDEN_TICKET_FEE).toBe(String(dai(0.5)))
    expect(env.ACCOUNT_GOLDEN_TICKET_MIN).toBe("0")
    expect(accountServiceSandboxEnv(values)).not.toHaveProperty("ACCOUNT_GOLDEN_TICKET_FEE")
  })

  it("turns link tickets on only when the stack deployed a link SIPA factory", () => {
    expect(accountServiceSandboxEnv(values)).not.toHaveProperty("ACCOUNT_LINK_TICKET_THRESHOLD")

    const linkTicket = { factory: "0xfa", token: "0xda", threshold: "10", funders: "0xf1,0xf2" }
    expect(accountServiceSandboxEnv({ ...values, linkTicket })).toMatchObject({
      ACCOUNT_LINK_SIPA_FACTORY: "0xfa",
      ACCOUNT_LINK_TICKET_TOKEN: "0xda",
      ACCOUNT_LINK_TICKET_THRESHOLD: "10",
      ACCOUNT_LINK_TICKET_FUNDERS: "0xf1,0xf2",
    })
  })

  it("writes only the ticket threshold, leaving the token, node and class ids to the profile", () => {
    expect(accountServiceSandboxEnv(values)).not.toHaveProperty("ACCOUNT_GOLDEN_TICKET_THRESHOLD")

    const env = accountServiceSandboxEnv({
      ...values,
      goldenTicketThreshold: SANDBOX_GOLDEN_TICKET_THRESHOLD,
    })
    expect(env.ACCOUNT_GOLDEN_TICKET_THRESHOLD).toBe(SANDBOX_GOLDEN_TICKET_THRESHOLD)
    for (const retired of [
      "ACCOUNT_GOLDEN_TICKET_TOKEN",
      "ACCOUNT_AZTEC_NODE_URL",
      "ACCOUNT_GOLDEN_TICKET_CLASS_IDS",
    ]) {
      expect(env).not.toHaveProperty(retired)
    }
  })
})
