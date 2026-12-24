import { describe, expect, it } from "vitest"
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  goldenTicketQuote,
  WITHDRAWAL_FEES,
} from "@obsidion/core/constants"
import {
  SANDBOX_GOLDEN_TICKET_THRESHOLD,
  accountServiceSandboxEnv,
  envFile,
  relayerSandboxEnv,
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
        withdrawalFee: WITHDRAWAL_FEES.dai!,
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

  it("writes the ticket threshold only when the deploy sets one", () => {
    expect(accountServiceSandboxEnv(values)).not.toHaveProperty("ACCOUNT_GOLDEN_TICKET_THRESHOLD")

    const env = accountServiceSandboxEnv({
      ...values,
      goldenTicketThreshold: SANDBOX_GOLDEN_TICKET_THRESHOLD,
    })
    expect(env.ACCOUNT_GOLDEN_TICKET_THRESHOLD).toBe(SANDBOX_GOLDEN_TICKET_THRESHOLD)
  })
})

describe("relayerSandboxEnv", () => {
  const relay = (n: string) => ({
    relayLedger: "0x" + n.repeat(64),
    relayVault: "0x" + "a".repeat(40),
    relayExecutor: "0x" + "b".repeat(40),
    oxideWithdrawer: "0x" + "c".repeat(40),
  })
  const values = {
    l1RpcUrl: "http://localhost:8545",
    aztecNodeUrl: "http://localhost:8080",
    enclaveUrl: "http://localhost:5071/rpc",
    relayerKey: "0x" + "2".repeat(64),
  }

  it("serves the deployment's ledger and vault, with Oxide withdrawals on", () => {
    const env = relayerSandboxEnv({ ...values, relay: relay("1") })

    expect(env.RELAY_LEDGER).toBe(relay("1").relayLedger)
    expect(env.RELAY_VAULT).toBe(relay("1").relayVault)
    // The relayer takes both or neither.
    expect(env.OXIDE_WITHDRAWER).toBe(relay("1").oxideWithdrawer)
    expect(env.OXIDE_ENCLAVE_URL).toBe(values.enclaveUrl)
  })

  it("keeps each ledger's state in a file of its own", () => {
    const first = relayerSandboxEnv({ ...values, relay: relay("1") })
    const second = relayerSandboxEnv({ ...values, relay: relay("2") })

    expect(first.RELAYER_STATE_PATH).not.toBe(second.RELAYER_STATE_PATH)
  })
})
