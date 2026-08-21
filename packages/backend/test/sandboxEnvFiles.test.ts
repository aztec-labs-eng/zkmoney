import { describe, expect, it } from "vitest"
import { accountServiceSandboxEnv, envFile } from "../scripts/sandboxEnvFiles.js"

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
    paymaster: "0x" + "33".repeat(20),
    domainOwnerPrivateKey: "0x" + "1".repeat(64),
    paymasterSignerPrivateKey: "0x" + "2".repeat(64),
    bundlerPrivateKey: "0x" + "3".repeat(64),
  }

  it("boots from the local sandbox profile — the triple, not addresses", () => {
    const env = accountServiceSandboxEnv(values)

    expect(env.CONFIG_PROFILE_URL).toBe("http://localhost:8083/profiles/sandbox.json")
    expect(env.CONFIG_EXPECTED_PROFILE_ID).toBe("sandbox")
    expect(env.NETWORK).toBe("sandbox")
  })

  it("writes none of the retired address vars", () => {
    const keys = Object.keys(accountServiceSandboxEnv(values))

    for (const retired of [
      "OXIDE_ACCOUNT_CHAIN_ID",
      "OXIDE_ACCOUNT_REGISTRY",
      "OXIDE_ACCOUNT_FACTORY",
      "OXIDE_ACCOUNT_ENS_DOMAIN",
    ]) {
      expect(keys).not.toContain(retired)
    }
  })

  it("keeps the surviving env surface: keys, self-mode paymaster, the L1 RPC override", () => {
    const env = accountServiceSandboxEnv(values)

    expect(env.OXIDE_ACCOUNT_L1_RPC_URL).toBe(values.l1RpcUrl)
    expect(env.OXIDE_ACCOUNT_PAYMASTER).toBe(values.paymaster)
    expect(env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY).toBe(values.domainOwnerPrivateKey)
    expect(env.OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY).toBe(values.paymasterSignerPrivateKey)
    expect(env.OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY).toBe(values.bundlerPrivateKey)
    expect(env.IS_TEST_MODE).toBe("true")
    expect(env.PORT).toBe("5060")
  })
})
