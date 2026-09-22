import { describe, expect, it } from "vitest"
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import {
  accountServiceSandboxEnv,
  envFile,
  SANDBOX_ENTITLEMENTS_TOKEN,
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
    min: dai(9.5),
    fee: dai(5),
    ask: REGISTRATION_ASK_DEPOSIT_TOTAL.standard,
    earnedMin,
    sweepFee: dai(0.5),
    earnedAsk: REGISTRATION_ASK_DEPOSIT_TOTAL.earned_tag,
  })

  it("writes both schedules only when the manifest carries a controller", () => {
    expect(accountServiceSandboxEnv(values)).not.toHaveProperty("ACCOUNT_REGISTRATION_MIN")
    expect(accountServiceSandboxEnv(values)).not.toHaveProperty("ACCOUNT_ENTITLEMENTS_TOKEN")

    const env = accountServiceSandboxEnv({ ...values, registrationTerms: terms(dai(4.4)) })
    expect(env.ACCOUNT_REGISTRATION_MIN).toBe(String(dai(9.5)))
    expect(env.ACCOUNT_REGISTRATION_FEE).toBe(String(dai(5)))
    // Both earned amounts come from the deployment, never from what a wallet asks for.
    expect(env.ACCOUNT_REGISTRATION_EARNED_MIN).toBe(String(dai(4.4)))
    expect(env.ACCOUNT_REGISTRATION_EARNED_FEE).toBe(String(dai(0.5)))
    expect(env.ACCOUNT_REGISTRATION_SWEEP_FEE).toBe(String(dai(0.5)))
    expect(env.ACCOUNT_FREE_WAIVER_MAX).toBe("500")
    expect(env.ACCOUNT_ENTITLEMENTS_TOKEN).toBe(SANDBOX_ENTITLEMENTS_TOKEN)
  })
})
