import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { request } from "node:http"
import type { AddressInfo } from "node:net"
import { keccak256, recoverMessageAddress, toBytes } from "viem"

import { loadConfig, type AccountServiceConfig, type ProfileSuppliedConfig } from "../../src/config.js"
import { OperatorSigner } from "../../src/signers/OperatorSigner.js"
import { chainFor, createL1PublicClient } from "../../src/clients.js"
import { createApp } from "../../app.js"
import { domainOnlyConfig } from "../harness/config.js"

const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const REGISTRY = `0x${"11".repeat(20)}`
const ADDR = `0x${"22".repeat(20)}`

async function requestStatus(
  url: string,
  { method = "GET", body }: { method?: string; body?: string } = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method,
        agent: false,
        headers: body
          ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) }
          : undefined,
      },
      (response) => {
        response.resume()
        response.once("end", () => resolve(response.statusCode ?? 0))
      },
    )
    req.once("error", reject)
    req.end(body)
  })
}

// Required outside test mode; captured in the snapshot so resetEnv keeps restoring it.
process.env.ACCOUNT_RATE_LIMIT_PEPPER = "test-pepper"
const ENV_SNAPSHOT = { ...process.env }
function resetEnv(): void {
  for (const k of Object.keys(process.env)) if (!(k in ENV_SNAPSHOT)) delete process.env[k]
  Object.assign(process.env, ENV_SNAPSHOT)
}
beforeEach(resetEnv)
afterEach(resetEnv)

// The profile side of each scenario; the env side stays whatever the case sets.
function profileFixture(overrides: Partial<ProfileSuppliedConfig> = {}): ProfileSuppliedConfig {
  return {
    chainId: 31337n,
    l1RpcUrl: "http://127.0.0.1:8545",
    registry: REGISTRY as ProfileSuppliedConfig["registry"],
    l2Token: `0x${"ab".repeat(32)}`,
    nodeUrl: "http://127.0.0.1:8080",
    ...overrides,
  }
}

describe("loadConfig — domain signer boot gates", () => {
  it("refuses IS_TEST_MODE on a public chain without ALLOW_TEST_MODE", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    expect(() => loadConfig(profileFixture({ chainId: 1n }))).toThrow(/IS_TEST_MODE/)
  })

  it("allows IS_TEST_MODE on a public chain under an explicit ALLOW_TEST_MODE override", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.ALLOW_TEST_MODE = "true"
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    expect(() => loadConfig(profileFixture({ chainId: 11155111n }))).not.toThrow()
  })

  it("refuses IS_TEST_MODE on a deployed tier (NODE_ENV=staging) even on a non-public chain", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.NODE_ENV = "staging"
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    expect(() => loadConfig(profileFixture({ chainId: 31337n }))).toThrow(/IS_TEST_MODE/)
  })

  it("allows IS_TEST_MODE on a deployed tier under an explicit ALLOW_TEST_MODE override", () => {
    process.env.IS_TEST_MODE = "true"
    process.env.ALLOW_TEST_MODE = "true"
    process.env.NODE_ENV = "staging"
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    expect(() => loadConfig(profileFixture({ chainId: 31337n }))).not.toThrow()
  })

  it("refuses IS_TEST_MODE on an unlisted public chain even with NODE_ENV unset", () => {
    process.env.IS_TEST_MODE = "true"
    delete process.env.NODE_ENV // a minimal container default — must not read as local/CI
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    // Base Sepolia: public, not in the dev allowlist.
    expect(() => loadConfig(profileFixture({ chainId: 84532n }))).toThrow(/IS_TEST_MODE/)
  })

  it("rejects a raw domainOwner key outside IS_TEST_MODE without ALLOW_RAW_KEYS", () => {
    process.env.ENABLED_SERVICES = "domain"
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    expect(() => loadConfig(profileFixture())).toThrow(/OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY/)
  })

  it("allows a raw key under ALLOW_RAW_KEYS outside test mode", () => {
    process.env.ALLOW_RAW_KEYS = "true"
    process.env.ENABLED_SERVICES = "domain"
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = KEY
    expect(() => loadConfig(profileFixture())).not.toThrow()
  })
})

describe("OperatorSigner — signMessage", () => {
  it("signMessage over a raw hash recovers to the signer address", async () => {
    const signer = await OperatorSigner.fromKeyMaterial({ label: "test", privateKey: KEY })
    const raw = keccak256(toBytes("a-domain-owner-hash"))
    const sig = await signer.signMessage(raw)
    const recovered = await recoverMessageAddress({ message: { raw }, signature: sig })
    expect(recovered.toLowerCase()).toBe(signer.address.toLowerCase())
  })
})

describe("clients — chain selection", () => {
  it("selects the right chain by id", () => {
    expect(chainFor(1n).id).toBe(1)
    expect(chainFor(11155111n).id).toBe(11155111)
    expect(chainFor(31337n).id).toBe(31337)
    expect(chainFor(12345n).id).toBe(12345)
  })

  it("builds a public client on the chosen chain", () => {
    const pc = createL1PublicClient("http://127.0.0.1:8545", 31337n)
    expect(pc.chain?.id).toBe(31337)
  })
})

describe("freeze kill-switch", () => {
  function fullConfig(over: Partial<AccountServiceConfig>): AccountServiceConfig {
    return domainOnlyConfig({
      registry: REGISTRY as `0x${string}`,
      domainOwnerPrivateKey: KEY,
      ...over,
    })
  }

  it("FREEZE=true 503s a mutating route but leaves GET /health live", async () => {
    const { app, shutdown } = await createApp(fullConfig({ freeze: true }))
    const server = app.listen(0)
    await new Promise((r) => server.once("listening", r))
    const port = (server.address() as AddressInfo).port
    const base = `http://127.0.0.1:${port}`
    try {
      const body = JSON.stringify({
        keyId: "d",
        nameHash: `0x${"11".repeat(32)}`,
        userAddress: ADDR,
      })
      const signStatus = await requestStatus(`${base}/domain/sign`, {
        method: "POST",
        body,
      })
      expect(signStatus).toBe(503)

      expect(await requestStatus(`${base}/health`)).toBe(200)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await shutdown()
    }
  })
})
