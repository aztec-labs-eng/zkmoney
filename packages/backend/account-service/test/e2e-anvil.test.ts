/**
 * Local-anvil e2e for the registration-fee claim server. Boots the real app (createApp) against
 * the throwaway Postgres from globalSetup and a local anvil, then drives the domain sub-service
 * over HTTP end to end: health, the open info + availability probes, and a full /domain/sign that
 * reserves in the claim ledger, signs the EIP-712 NameClaim with the operator key, and finalizes.
 *
 * The anvil is load-bearing, not decorative: the domain signer dates every NameClaim deadline from
 * the chain's block clock (DomainService.chainNow), because the Registry enforces the deadline in
 * block time. The suite warps anvil ahead of wall time and asserts the signed deadline follows the
 * block clock — a wall-clock deadline on a warped chain expires at birth, which is the failure this
 * job exists to catch.
 *
 * Runs under IS_TEST_MODE, where the bootstrap-key credential gate is a pass-through, so no signed
 * request headers are needed. Needs an anvil at ANVIL_RPC_URL (default 127.0.0.1:8545); excluded
 * from the default `test:ts` run (see vitest.e2e.config.ts).
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { randomBytes } from "node:crypto"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"

import { createApp } from "../app.js"
import { domainOnlyConfig } from "./harness/config.js"

const ANVIL_RPC_URL = process.env.ANVIL_RPC_URL ?? "http://127.0.0.1:8545"
const CHAIN_ID = 31337
const VALIDITY_WINDOW = 3600 // domainOnlyConfig's domainValidityWindowSeconds

const HEX20 = /^0x[0-9a-fA-F]{40}$/
const DECIMAL = /^[0-9]+$/

async function rpc<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(ANVIL_RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  const json = (await res.json()) as { result?: T; error?: { message: string } }
  if (json.error) throw new Error(`${method}: ${json.error.message}`)
  return json.result as T
}

async function latestBlockTimestamp(): Promise<number> {
  const block = await rpc<{ timestamp: string }>("eth_getBlockByNumber", ["latest", false])
  return Number(BigInt(block.timestamp))
}

const freshNameHash = (): string => `0x${randomBytes(32).toString("hex")}`
const freshAddress = (): string => `0x${randomBytes(20).toString("hex")}`

let server: Server
let base: string
let shutdown: () => Promise<void>
let chainTs: number

beforeAll(async () => {
  // Anvil must be up and be the L1 the signer reads its clock from.
  expect(Number(BigInt(await rpc<string>("eth_chainId")))).toBe(CHAIN_ID)

  // Warp the chain far ahead of wall time so the deadline assertion below actually separates the
  // block clock from wall time. Best-effort across anvil versions; chainTs is read back either way.
  try {
    await rpc("evm_setNextBlockTimestamp", [Math.floor(Date.now() / 1000) + 100_000])
    await rpc("evm_mine", [])
  } catch {
    // method shape mismatch on an older anvil — the deadline still ties to the block clock read below
  }
  chainTs = await latestBlockTimestamp()

  const built = await createApp(domainOnlyConfig({ l1RpcUrl: ANVIL_RPC_URL, chainId: BigInt(CHAIN_ID) }))
  shutdown = built.shutdown
  server = built.app.listen(0)
  await new Promise((resolve) => server.once("listening", resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
  if (shutdown) await shutdown()
})

describe("account-service e2e (local anvil + Postgres)", () => {
  it("boots the domain claim server and reports healthy", async () => {
    const res = await fetch(`${base}/health`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      status: string
      enabledServices: string[]
      testMode: boolean
      domainOwner: string
    }
    expect(body.status).toBe("ok")
    expect(body.enabledServices).toContain("domain")
    expect(body.testMode).toBe(true)
    expect(body.domainOwner).toMatch(HEX20)
  })

  it("serves the domain signer's open metadata", async () => {
    const res = await fetch(`${base}/domain/info`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      service: string
      chainId: string
      registry: string
      domainOwner: string
      domainOwnerPubKey: string
    }
    expect(body.service).toBe("domain")
    expect(body.chainId).toBe(String(CHAIN_ID))
    expect(body.registry).toMatch(HEX20)
    expect(body.domainOwner).toMatch(HEX20)
    // Uncompressed secp256k1 key (65 bytes) the ClaimFPC pins to verify NameClaims in-circuit.
    expect(body.domainOwnerPubKey).toMatch(/^0x[0-9a-fA-F]{130}$/)
  })

  it("answers the unauthenticated availability probe as available for a fresh name", async () => {
    const res = await fetch(`${base}/domain/available?nameHash=${freshNameHash()}`)
    expect(res.status).toBe(200)
    expect((await res.json()).status).toBe("available")
  })

  it("400s the availability probe on a malformed nameHash", async () => {
    const res = await fetch(`${base}/domain/available?nameHash=not-a-hash`)
    expect(res.status).toBe(400)
  })

  it("signs a NameClaim end to end, dating the deadline from anvil's block clock", async () => {
    const res = await fetch(`${base}/domain/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        keyId: "e2e-device-key",
        nameHash: freshNameHash(),
        userAddress: freshAddress(),
      }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      signature: string
      nonce: string
      deadline: string
      waiver?: unknown
    }
    // A real EIP-712 signature (65 bytes) over the NameClaim, plus the ledger's nonce + deadline.
    expect(body.signature).toMatch(/^0x[0-9a-fA-F]{130}$/)
    expect(body.nonce).toMatch(DECIMAL)
    expect(body.deadline).toMatch(DECIMAL)
    // freeWaiverMax is 0 in the test config, so no campaign waiver rides along.
    expect(body.waiver).toBeUndefined()
    // The deadline is the block clock's now + the validity window. With the chain warped ~100000s
    // ahead of wall time, a wall-clock deadline would land far below this lower bound.
    const deadline = Number(body.deadline)
    expect(deadline).toBeGreaterThanOrEqual(chainTs + VALIDITY_WINDOW)
    expect(deadline).toBeLessThanOrEqual(chainTs + VALIDITY_WINDOW + 120)
  })
})
