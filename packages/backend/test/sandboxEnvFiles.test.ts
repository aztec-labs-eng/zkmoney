import { describe, expect, it } from "vitest"
import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  GOLDEN_TICKET_PROVER_TIP,
  WITHDRAW_PROCESSOR_TIP,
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

  it("writes the standard schedule only when the manifest carries a controller", () => {
    expect(accountServiceSandboxEnv(values)).not.toHaveProperty("ACCOUNT_REGISTRATION_MIN")

    const env = accountServiceSandboxEnv({ ...values, registrationTerms: { min: "10", fee: "5" } })
    expect(env.ACCOUNT_REGISTRATION_MIN).toBe("10")
    expect(env.ACCOUNT_REGISTRATION_FEE).toBe("5")
  })

  it("writes the reduced schedule and the sweep floor it must clear when given", () => {
    expect(accountServiceSandboxEnv(values)).not.toHaveProperty("ACCOUNT_REGISTRATION_SWEEP_FEE")

    const env = accountServiceSandboxEnv({
      ...values,
      waivedTerms: { min: "0", fee: "500000000000000000" },
      registrationSweepFee: "500000000000000000",
    })
    expect(env.ACCOUNT_WAIVED_REGISTRATION_MIN).toBe("0")
    expect(env.ACCOUNT_WAIVED_REGISTRATION_FEE).toBe("500000000000000000")
    expect(env.ACCOUNT_REGISTRATION_SWEEP_FEE).toBe("500000000000000000")
  })

  it("defaults the ticket threshold above the slice the sandbox schedule burns", () => {
    const sandboxSweepFee = 500_000_000_000_000_000n
    const slice =
      sandboxSweepFee +
      GOLDEN_TICKET_BRIDGE_REMAINDER +
      WITHDRAW_PROCESSOR_TIP +
      GOLDEN_TICKET_PROVER_TIP
    expect(BigInt(SANDBOX_GOLDEN_TICKET_THRESHOLD)).toBeGreaterThan(slice)
  })

  it("writes the golden ticket quartet and the reduced-schedule cap when given", () => {
    const env = accountServiceSandboxEnv({
      ...values,
      reducedTermsMax: "500",
      goldenTicket: {
        threshold: SANDBOX_GOLDEN_TICKET_THRESHOLD,
        token: `0x${"ab".repeat(32)}`,
        classIds: `0x${"11".repeat(32)},0x${"22".repeat(32)}`,
        nodeUrl: "http://localhost:8080",
      },
    })
    expect(env.ACCOUNT_FREE_WAIVER_MAX).toBe("500")
    expect(env.ACCOUNT_GOLDEN_TICKET_THRESHOLD).toBe(SANDBOX_GOLDEN_TICKET_THRESHOLD)
    expect(env.ACCOUNT_GOLDEN_TICKET_TOKEN).toBe(`0x${"ab".repeat(32)}`)
    expect(env.ACCOUNT_GOLDEN_TICKET_CLASS_IDS).toBe(`0x${"11".repeat(32)},0x${"22".repeat(32)}`)
    expect(env.ACCOUNT_AZTEC_NODE_URL).toBe("http://localhost:8080")
  })
})
