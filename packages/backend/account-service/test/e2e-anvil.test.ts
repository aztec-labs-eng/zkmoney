/**
 * Local-anvil e2e (plan §5). Stands up the registration set on an external anvil
 * and drives the running service end-to-end against it.
 *
 * Phase 1 (U1): proves the already-built a2 domain-signer — domain.sign → the user
 * self-submits `userSignup` → the name is claimed on-chain. No a1 service code.
 *
 * Requires an external anvil at ANVIL_RPC_URL (default 127.0.0.1:8545) and the
 * throwaway Postgres from globalSetup. Excluded from the default `test:ts` run.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import {
  type Address,
  type Hex,
  type WalletClient,
  createWalletClient,
  http,
  keccak256,
  toBytes,
  zeroAddress,
} from "viem"
import { foundry } from "viem/chains"
import { getUser, readUserAddress, userSignup, type UserArg } from "@oxide/l1-contracts"

import { createApp } from "../app.js"
import type { AccountServiceConfig } from "../src/config.js"
import {
  ANVIL_RPC_URL,
  type HarnessClients,
  type RegistrationSet,
  createHarnessClients,
  deployRegistrationSet,
} from "./harness/deployRegistrationSet.js"

const CHAIN_ID = BigInt(foundry.id)

let clients: HarnessClients
let set: RegistrationSet

beforeAll(async () => {
  clients = await createHarnessClients()
  set = await deployRegistrationSet({
    deployerWallet: clients.deployerWallet,
    publicClient: clients.publicClient,
    sponsor: clients.accounts.sponsor.address,
    domainOwner: clients.accounts.domainOwner.address,
  })
}, 120_000)

interface RunningApp {
  baseUrl: string
  server: Server
  shutdown: () => Promise<void>
}

/** Starts the express app on an ephemeral port and returns its base URL. */
async function startApp(config: Partial<AccountServiceConfig>): Promise<RunningApp> {
  const { app, shutdown } = await createApp({
    port: 0,
    enabledServices: ["domain"],
    IS_TEST_MODE: true,
    chainId: CHAIN_ID,
    registry: set.registry,
    domainOwnerPrivateKey: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
    domainValidityWindowSeconds: 3600,
    reservationLeaseSeconds: 120,
    maxClaimAttempts: 5,
    ...config,
  } as AccountServiceConfig)

  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s))
  })
  const port = (server.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    server,
    shutdown: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await shutdown()
    },
  }
}

async function postJson(
  baseUrl: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => undefined)
  return { status: res.status, json }
}

/** A minimal valid UserArg: userSignup only validates nameHash + the domainAuth. */
function userRecord(nameHash: Hex): UserArg {
  return {
    nameHash,
    l2Address: `0x${"00".repeat(32)}` as Hex,
    rollupVersion: 1n,
    stealthPublicKey: { x: 0n, y: 0n },
    resolver: zeroAddress,
  }
}

describe("a2 domain-signer (local anvil)", () => {
  let running: RunningApp

  beforeAll(async () => {
    running = await startApp({ enabledServices: ["domain"] })
  })

  afterAll(async () => {
    await running?.shutdown()
  })

  it("etches the EntryPoint runtime at the canonical address", async () => {
    const code = await clients.publicClient.getCode({ address: set.entryPoint })
    expect(code).toBeDefined()
    expect((code ?? "0x").length).toBeGreaterThan(2)
  })

  it("domain.sign → self-submitted userSignup claims the name on-chain", async () => {
    const user = clients.accounts.user
    const nameHash = keccak256(toBytes("namehash(alice.oxide.eth)"))

    const { status, json } = await postJson(running.baseUrl, "/domain/sign", {
      keyId: "device-a2-1",
      nameHash,
      userAddress: user.address,
    })
    expect(status).toBe(200)
    expect(json.signature).toMatch(/^0x[0-9a-fA-F]+$/)

    const userWallet: WalletClient = createWalletClient({
      account: user,
      chain: foundry,
      transport: http(ANVIL_RPC_URL),
    })
    await userSignup(userWallet, clients.publicClient, set.registry, userRecord(nameHash), {
      nonce: BigInt(json.nonce),
      deadline: BigInt(json.deadline),
      signature: json.signature as Hex,
    })

    const stored = await getUser(clients.publicClient, set.registry, user.address)
    expect(stored.nameHash.toLowerCase()).toBe(nameHash.toLowerCase())
    const claimant: Address = await readUserAddress(clients.publicClient, set.registry, nameHash)
    expect(claimant.toLowerCase()).toBe(user.address.toLowerCase())
  })
})
