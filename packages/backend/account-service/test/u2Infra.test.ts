import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { AddressInfo } from "node:net"
import { keccak256, recoverMessageAddress, toBytes } from "viem"

import { loadConfig, type AccountServiceConfig } from "../src/config.js"
import { OperatorSigner } from "../src/signers/OperatorSigner.js"
import { ENTRYPOINT, chainFor, createBundlerWalletClient, createL1PublicClient } from "../src/clients.js"
import { createApp } from "../app.js"

const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const KMS_ARN = "arn:aws:kms:us-east-1:000000000000:key/dummy"
const REGISTRY = `0x${"11".repeat(20)}`
const ADDR = `0x${"22".repeat(20)}`

const ENV_SNAPSHOT = { ...process.env }
function resetEnv(): void {
  for (const k of Object.keys(process.env)) if (!(k in ENV_SNAPSHOT)) delete process.env[k]
  Object.assign(process.env, ENV_SNAPSHOT)
}
beforeEach(resetEnv)
afterEach(resetEnv)

describe("loadConfig — a1 fields + custody gate", () => {
  it("populates every a1 field when paymaster + bundler are enabled", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.OXIDE_ACCOUNT_CHAIN_ID = "31337"
    process.env.ENABLED_SERVICES = "domain,paymaster,bundler"
    process.env.OXIDE_ACCOUNT_REGISTRY = REGISTRY
    process.env.OXIDE_ACCOUNT_L1_RPC_URL = "http://127.0.0.1:8545"
    process.env.OXIDE_ACCOUNT_FACTORY = ADDR
    process.env.OXIDE_ACCOUNT_PAYMASTER = ADDR
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    process.env.OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY = KEY
    process.env.OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY = KEY

    const config = loadConfig()
    expect(config.l1RpcUrl).toBe("http://127.0.0.1:8545")
    expect(config.factory).toBe(ADDR)
    expect(config.paymaster).toBe(ADDR)
    expect(config.bundlerPrivateKey).toBe(KEY)
    expect(config.paymasterSignerPrivateKey).toBe(KEY)
    expect(config.freeze).toBe(false)
    expect(config.signupQuotaPerDevice).toBe(3)
    expect(config.paymasterVerificationGasLimit).toBe(100000n)
    expect(config.paymasterPostOpGasLimit).toBe(50000n)
    expect(config.gasCaps.maxVerificationGasLimit).toBe(500000n)
    expect(config.gasCaps.maxFeePerGas).toBe(200000000000n)
    expect(config.perOpMaxCostWei).toBeGreaterThan(0n)
  })

  it("rejects a raw bundler key outside IS_TEST_MODE without ALLOW_RAW_KEYS", () => {
    process.env.ENABLED_SERVICES = "domain,bundler"
    process.env.OXIDE_ACCOUNT_REGISTRY = REGISTRY
    process.env.OXIDE_ACCOUNT_L1_RPC_URL = "http://127.0.0.1:8545"
    process.env.OXIDE_ACCOUNT_FACTORY = ADDR
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN = KMS_ARN
    process.env.OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY = KEY
    expect(() => loadConfig()).toThrow(/OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY/)
  })

  it("rejects a raw paymaster-signer key outside IS_TEST_MODE without ALLOW_RAW_KEYS", () => {
    process.env.ENABLED_SERVICES = "domain,paymaster"
    process.env.OXIDE_ACCOUNT_REGISTRY = REGISTRY
    process.env.OXIDE_ACCOUNT_L1_RPC_URL = "http://127.0.0.1:8545"
    process.env.OXIDE_ACCOUNT_PAYMASTER = ADDR
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN = KMS_ARN
    process.env.OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY = KEY
    expect(() => loadConfig()).toThrow(/OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY/)
  })

  it("allows a raw key under ALLOW_RAW_KEYS outside test mode", () => {
    process.env.ALLOW_RAW_KEYS = "true"
    process.env.ENABLED_SERVICES = "domain,bundler"
    process.env.OXIDE_ACCOUNT_REGISTRY = REGISTRY
    process.env.OXIDE_ACCOUNT_L1_RPC_URL = "http://127.0.0.1:8545"
    process.env.OXIDE_ACCOUNT_FACTORY = ADDR
    process.env.OXIDE_ACCOUNT_PAYMASTER = ADDR
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN = KMS_ARN
    process.env.OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY = KEY
    expect(() => loadConfig()).not.toThrow()
  })

  it("requires OXIDE_ACCOUNT_PAYMASTER when bundler is enabled (it re-validates the sponsor)", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.OXIDE_ACCOUNT_CHAIN_ID = "31337"
    process.env.ENABLED_SERVICES = "domain,bundler"
    process.env.OXIDE_ACCOUNT_REGISTRY = REGISTRY
    process.env.OXIDE_ACCOUNT_L1_RPC_URL = "http://127.0.0.1:8545"
    process.env.OXIDE_ACCOUNT_FACTORY = ADDR
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    process.env.OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY = KEY
    expect(() => loadConfig()).toThrow(/OXIDE_ACCOUNT_PAYMASTER/)
  })

  it("refuses IS_TEST_MODE on a public chain without ALLOW_TEST_MODE", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.OXIDE_ACCOUNT_CHAIN_ID = "1"
    process.env.OXIDE_ACCOUNT_REGISTRY = REGISTRY
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    expect(() => loadConfig()).toThrow(/IS_TEST_MODE/)
  })

  it("allows IS_TEST_MODE on a public chain under an explicit ALLOW_TEST_MODE override", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.ALLOW_TEST_MODE = "true"
    process.env.OXIDE_ACCOUNT_CHAIN_ID = "11155111"
    process.env.OXIDE_ACCOUNT_REGISTRY = REGISTRY
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    expect(() => loadConfig()).not.toThrow()
  })

  it("refuses IS_TEST_MODE on a deployed tier (NODE_ENV=staging) even on a non-public chain", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.NODE_ENV = "staging"
    process.env.OXIDE_ACCOUNT_CHAIN_ID = "31337"
    process.env.OXIDE_ACCOUNT_REGISTRY = REGISTRY
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    expect(() => loadConfig()).toThrow(/IS_TEST_MODE/)
  })

  it("allows IS_TEST_MODE on a deployed tier under an explicit ALLOW_TEST_MODE override", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.ALLOW_TEST_MODE = "true"
    process.env.NODE_ENV = "staging"
    process.env.OXIDE_ACCOUNT_CHAIN_ID = "31337"
    process.env.OXIDE_ACCOUNT_REGISTRY = REGISTRY
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    expect(() => loadConfig()).not.toThrow()
  })

  it("refuses IS_TEST_MODE on an unlisted public chain even with NODE_ENV unset", () => {
    process.env.IS_TEST_MODE = "true"
    delete process.env.NODE_ENV // a minimal container default — must not read as local/CI
    process.env.OXIDE_ACCOUNT_CHAIN_ID = "84532" // Base Sepolia: public, not in the dev allowlist
    process.env.OXIDE_ACCOUNT_REGISTRY = REGISTRY
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    expect(() => loadConfig()).toThrow(/IS_TEST_MODE/)
  })
})

describe("OperatorSigner — signMessage", () => {
  it("signMessage over a raw hash recovers to the signer address", async () => {
    const signer = await OperatorSigner.fromKeyMaterial({ label: "test", privateKey: KEY })
    const raw = keccak256(toBytes("a-paymaster-hash"))
    const sig = await signer.signMessage(raw)
    const recovered = await recoverMessageAddress({ message: { raw }, signature: sig })
    expect(recovered.toLowerCase()).toBe(signer.address.toLowerCase())
  })
})

describe("clients — chain selection + ENTRYPOINT", () => {
  it("exports the canonical EntryPoint and selects the right chain by id", () => {
    expect(ENTRYPOINT).toBe("0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108")
    expect(chainFor(1n).id).toBe(1)
    expect(chainFor(11155111n).id).toBe(11155111)
    expect(chainFor(31337n).id).toBe(31337)
    expect(chainFor(12345n).id).toBe(12345)
  })

  it("builds a public client and a bundler wallet client on the chosen chain", async () => {
    const signer = await OperatorSigner.fromKeyMaterial({ label: "bundler", privateKey: KEY })
    const pc = createL1PublicClient("http://127.0.0.1:8545", 31337n)
    expect(pc.chain?.id).toBe(31337)
    const wc = createBundlerWalletClient(signer.localAccount, "http://127.0.0.1:8545", 11155111n)
    expect(wc.chain?.id).toBe(11155111)
    expect(wc.account?.address.toLowerCase()).toBe(signer.address.toLowerCase())
  })
})

describe("freeze kill-switch", () => {
  function fullConfig(over: Partial<AccountServiceConfig>): AccountServiceConfig {
    return {
      port: 0,
      enabledServices: ["domain"],
      IS_TEST_MODE: true,
      freeze: false,
      chainId: 31337n,
      registry: REGISTRY as `0x${string}`,
      domainOwnerPrivateKey: KEY,
      domainValidityWindowSeconds: 3600,
      reservationLeaseSeconds: 120,
      maxClaimAttempts: 5,
      paymasterValidityWindowSeconds: 180,
      paymasterVerificationGasLimit: 100000n,
      paymasterPostOpGasLimit: 50000n,
      gasCaps: {
        maxVerificationGasLimit: 500000n,
        maxCallGasLimit: 1000000n,
        maxPreVerificationGas: 500000n,
        maxFeePerGas: 200000000000n,
        maxPriorityFeePerGas: 20000000000n,
      },
      feeFloors: {
        tipFloorWei: 2000000000n,
        baseFeeMultiplierPct: 300n,
        userOpTipFloorWei: 1000000000n,
        userOpMaxFeeFloorWei: 2000000000n,
      },
      asyncEnabled: false,
      perOpMaxCostWei: 430000000000000000n,
      signupQuotaPerDevice: 3,
      acceptedCredentials: ["app-attest"],
      funding: {
        enabled: false,
        pollIntervalMs: 60000,
        warnOps: 50,
        pageOps: 20,
        criticalOps: 5,
        autoTopUp: false,
        topUpToOps: 50,
        dailyTopUpCapWei: 0n,
      },
      ...over,
    }
  }

  it("FREEZE=true 503s a mutating route but leaves GET /health live", async () => {
    const { app, shutdown } = await createApp(fullConfig({ freeze: true }))
    const server = app.listen(0)
    await new Promise((r) => server.once("listening", r))
    const port = (server.address() as AddressInfo).port
    const base = `http://127.0.0.1:${port}`
    try {
      const signRes = await fetch(`${base}/domain/sign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ keyId: "d", nameHash: `0x${"11".repeat(32)}`, userAddress: ADDR }),
      })
      expect(signRes.status).toBe(503)

      const health = await fetch(`${base}/health`)
      expect(health.status).toBe(200)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await shutdown()
    }
  })
})
