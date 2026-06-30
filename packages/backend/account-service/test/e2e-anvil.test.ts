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
import { type PrivateKeyAccount, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  type PackedUserOperation,
  type R1KeyArg,
  buildUpgradeDigest,
  buildUserOp,
  encodeExecuteBatch,
  encodeUserOpSignature,
  encodeUserSignup,
  getAccountNonce,
  getUser,
  getUserOpHash,
  predictAccountAddress,
  readUserAddress,
  userSignup,
  type UserArg,
} from "@oxide/l1-contracts"

import { createApp } from "../app.js"
import type { AccountServiceConfig } from "../src/config.js"
import { ENTRYPOINT } from "../src/clients.js"
import { isBundlerAllowlisted } from "../src/preflight.js"
import { serializeUserOp, toPackedUserOp } from "../src/services/userOp.js"
import {
  ANVIL_PRIVATE_KEYS,
  ANVIL_RPC_URL,
  type HarnessClients,
  type RegistrationSet,
  createHarnessClients,
  deployFundedPaymaster,
  deployRegistrationSet,
} from "./harness/deployRegistrationSet.js"
import { P256_N, hashToScalar, p256R1Key, webAuthnSign } from "./harness/webauthn.js"

const CHAIN_ID = BigInt(foundry.id)

let clients: HarnessClients
let set: RegistrationSet

beforeAll(async () => {
  clients = await createHarnessClients()
  set = await deployRegistrationSet({
    deployerWallet: clients.deployerWallet,
    publicClient: clients.publicClient,
    sponsor: clients.accounts.sponsor.address,
    bundler: clients.accounts.bundler.address,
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
    freeze: false,
    chainId: CHAIN_ID,
    registry: set.registry,
    domainOwnerPrivateKey: ANVIL_PRIVATE_KEYS.domainOwner,
    domainValidityWindowSeconds: 3600,
    reservationLeaseSeconds: 120,
    maxClaimAttempts: 5,
    paymasterValidityWindowSeconds: 180,
    paymasterVerificationGasLimit: 200_000n,
    paymasterPostOpGasLimit: 100_000n,
    gasCaps: {
      maxVerificationGasLimit: 1_000_000n,
      maxCallGasLimit: 2_000_000n,
      maxPreVerificationGas: 1_000_000n,
      maxFeePerGas: 200_000_000_000n,
      maxPriorityFeePerGas: 20_000_000_000n,
    },
    perOpMaxCostWei: 430_000_000_000_000_000n,
    signupQuotaPerDevice: 3,
    funding: {
      enabled: false,
      pollIntervalMs: 60_000,
      warnOps: 50,
      pageOps: 20,
      criticalOps: 5,
      autoTopUp: false,
      topUpToOps: 50,
      dailyTopUpCapWei: 0n,
    },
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

// ── a1 gasless onboarding ──────────────────────────────────────────────────

interface A1Device {
  keyId: string
  /** The bootstrap EOA (CREATE2 salt). Only signs the upgrade digest — never funded. */
  bootstrap: PrivateKeyAccount
  r1Scalar: bigint
  r1Key: R1KeyArg
}

/** A fresh device with a unique bootstrap EOA (so each onboards a distinct account). */
function makeDevice(keyId: string, seed: string): A1Device {
  const bootstrap = privateKeyToAccount(keccak256(toBytes(`bootstrap:${seed}`)))
  const r1Scalar = hashToScalar(`r1:${seed}`, P256_N)
  return { keyId, bootstrap, r1Scalar, r1Key: p256R1Key(r1Scalar) }
}

interface OnboardResult {
  account: Address
  bootstrap: { status: number; json: any }
  sponsor: { status: number; json: any }
  bundle: { status: number; json: any }
}

/**
 * The full a1 flow: bootstrap (deploy + upgrade) -> domain.sign -> build the
 * userSignup UserOp -> sponsor -> r1-sign via synthetic WebAuthn -> bundle.
 * `signWith` overrides the r1 scalar used to sign (for the bad-sig case).
 */
async function onboardA1(
  app: RunningApp,
  device: A1Device,
  nameHash: Hex,
  signWith?: bigint,
): Promise<OnboardResult> {
  const account = await predictAccountAddress(clients.publicClient, set.factory, device.bootstrap.address)
  const upgradeSignature = await device.bootstrap.signMessage({
    message: { raw: buildUpgradeDigest(foundry.id, account, device.r1Key, "0x") },
  })
  const bootstrap = await postJson(app.baseUrl, "/bundler/bootstrap", {
    keyId: device.keyId,
    bootstrap: device.bootstrap.address,
    r1Key: device.r1Key,
    metadata: "0x",
    upgradeSignature,
  })

  const sign = await postJson(app.baseUrl, "/domain/sign", {
    keyId: device.keyId,
    nameHash,
    userAddress: account,
  })

  const callData = encodeExecuteBatch([
    {
      target: set.registry,
      value: 0n,
      data: encodeUserSignup(userRecord(nameHash), {
        nonce: BigInt(sign.json.nonce),
        deadline: BigInt(sign.json.deadline),
        signature: sign.json.signature as Hex,
      }),
    },
  ])
  const nonce = await getAccountNonce(clients.publicClient, ENTRYPOINT, account)
  const op = buildUserOp({ sender: account, nonce, callData })

  const sponsor = await postJson(app.baseUrl, "/paymaster/sponsor", {
    keyId: device.keyId,
    userOp: serializeUserOp(op),
  })

  const sponsoredOp: PackedUserOperation = toPackedUserOp(sponsor.json.userOp)
  const signedOp: PackedUserOperation = {
    ...sponsoredOp,
    signature: encodeUserOpSignature(0n, webAuthnSign(signWith ?? device.r1Scalar, sponsor.json.userOpHash)),
  }

  const bundle = await postJson(app.baseUrl, "/bundler/bundle", {
    keyId: device.keyId,
    userOp: serializeUserOp(signedOp),
  })

  return { account, bootstrap, sponsor, bundle }
}

async function startA1App(): Promise<RunningApp> {
  return startApp({
    enabledServices: ["domain", "paymaster", "bundler"],
    l1RpcUrl: ANVIL_RPC_URL,
    factory: set.factory,
    paymaster: set.paymaster,
    bundlerPrivateKey: ANVIL_PRIVATE_KEYS.bundler,
    paymasterSignerPrivateKey: ANVIL_PRIVATE_KEYS.sponsor,
  })
}

describe("a1 gasless onboarding tracer (local anvil)", () => {
  let running: RunningApp

  beforeAll(async () => {
    running = await startA1App()
  })

  afterAll(async () => {
    await running?.shutdown()
  })

  it("sponsors a full userSignup onboarding — name claimed, user paid no L1 gas", async () => {
    const device = makeDevice("device-tracer", "tracer")
    const nameHash = keccak256(toBytes("namehash(tracer.oxide.eth)"))

    const out = await onboardA1(running, device, nameHash)
    expect(out.bootstrap.status).toBe(200)
    expect(out.sponsor.status).toBe(200)
    expect(out.bundle.status).toBe(200)
    expect(out.bundle.json.success).toBe(true)

    const stored = await getUser(clients.publicClient, set.registry, out.account)
    expect(stored.nameHash.toLowerCase()).toBe(nameHash.toLowerCase())
    expect(await clients.publicClient.getBalance({ address: out.account })).toBe(0n)
  })

  it("a deliberately-broken WebAuthn sig reverts the handleOps tx (no false success)", async () => {
    const device = makeDevice("device-badsig", "badsig")
    const nameHash = keccak256(toBytes("namehash(badsig.oxide.eth)"))
    // Sign with a different r1 scalar than the account's key -> validation reverts.
    const out = await onboardA1(running, device, nameHash, hashToScalar("r1:wrong", P256_N))
    expect(out.bundle.status).toBe(502)
  })
})

// ── a1 Tier-A negatives + ledger one-shot ───────────────────────────────────

/** bootstrap + domain.sign + build the userSignup op (unsigned, unsponsored). */
async function prepareSignupOp(
  app: RunningApp,
  device: A1Device,
  nameHash: Hex,
): Promise<{ account: Address; op: PackedUserOperation }> {
  const account = await predictAccountAddress(clients.publicClient, set.factory, device.bootstrap.address)
  const upgradeSignature = await device.bootstrap.signMessage({
    message: { raw: buildUpgradeDigest(foundry.id, account, device.r1Key, "0x") },
  })
  await postJson(app.baseUrl, "/bundler/bootstrap", {
    keyId: device.keyId,
    bootstrap: device.bootstrap.address,
    r1Key: device.r1Key,
    metadata: "0x",
    upgradeSignature,
  })
  const sign = await postJson(app.baseUrl, "/domain/sign", { keyId: device.keyId, nameHash, userAddress: account })
  const callData = encodeExecuteBatch([
    {
      target: set.registry,
      value: 0n,
      data: encodeUserSignup(userRecord(nameHash), {
        nonce: BigInt(sign.json.nonce),
        deadline: BigInt(sign.json.deadline),
        signature: sign.json.signature as Hex,
      }),
    },
  ])
  const nonce = await getAccountNonce(clients.publicClient, ENTRYPOINT, account)
  return { account, op: buildUserOp({ sender: account, nonce, callData }) }
}

const sponsorRaw = (app: RunningApp, keyId: string, op: PackedUserOperation) =>
  postJson(app.baseUrl, "/paymaster/sponsor", { keyId, userOp: serializeUserOp(op) })
const bundleRaw = (app: RunningApp, keyId: string, op: PackedUserOperation) =>
  postJson(app.baseUrl, "/bundler/bundle", { keyId, userOp: serializeUserOp(op) })

const DUMMY_SENDER = `0x${"99".repeat(20)}` as Address

/** A userSignup execute-batch with dummy auth — the allowlist decodes shape, never the sig. */
function signupCall(nameHash: Hex) {
  return {
    target: set.registry,
    value: 0n,
    data: encodeUserSignup(userRecord(nameHash), {
      nonce: 1n,
      deadline: 9_999_999_999n,
      signature: `0x${"cc".repeat(65)}` as Hex,
    }),
  }
}

describe("a1 Tier-A negatives + ledger one-shot (local anvil)", () => {
  let running: RunningApp

  beforeAll(async () => {
    running = await startA1App()
  })

  afterAll(async () => {
    await running?.shutdown()
  })

  it("replays the same sponsorship for a repeated op — never mints a second", async () => {
    const device = makeDevice("device-replay", "replay")
    const nameHash = keccak256(toBytes("namehash(replay.oxide.eth)"))
    const { op } = await prepareSignupOp(running, device, nameHash)

    const first = await sponsorRaw(running, device.keyId, op)
    expect(first.status).toBe(200)
    const again = await sponsorRaw(running, device.keyId, op)
    expect(again.status).toBe(200)
    // Same request fingerprint -> the stored grant is replayed byte-for-byte.
    expect(again.json.userOp.paymasterAndData).toBe(first.json.userOp.paymasterAndData)

    // A different op (changed nonce) for the same device/name while that grant is
    // still live is refused — the live paymaster sig can't be revoked, so signing a
    // second would let one device/name burn the deposit twice.
    const variant = { ...op, nonce: op.nonce + 1n }
    expect((await sponsorRaw(running, device.keyId, variant)).status).toBe(409)
  })

  it("rejects a disallowed target at sponsor and re-rejects at relay", async () => {
    const nameHash = keccak256(toBytes("namehash(badtarget.oxide.eth)"))
    // userSignup selector, but pointed at the paymaster instead of the Registry.
    const op = buildUserOp({
      sender: DUMMY_SENDER,
      nonce: 0n,
      callData: encodeExecuteBatch([{ ...signupCall(nameHash), target: set.paymaster }]),
    })
    expect((await sponsorRaw(running, "device-badtarget", op)).status).toBe(400)
    expect((await bundleRaw(running, "device-badtarget", op)).status).toBe(400)
  })

  it("rejects a disallowed selector at sponsor", async () => {
    const callData = encodeExecuteBatch([
      { target: set.registry, value: 0n, data: `0x12345678${"00".repeat(32)}` as Hex },
    ])
    const op = buildUserOp({ sender: DUMMY_SENDER, nonce: 0n, callData })
    expect((await sponsorRaw(running, "device-badsel", op)).status).toBe(400)
  })

  it("rejects over-cap packed gas at sponsor", async () => {
    const nameHash = keccak256(toBytes("namehash(overgas.oxide.eth)"))
    const op = buildUserOp({
      sender: DUMMY_SENDER,
      nonce: 0n,
      callData: encodeExecuteBatch([signupCall(nameHash)]),
      gas: { verificationGasLimit: 2_000_000n }, // > gasCaps.maxVerificationGasLimit (1_000_000)
    })
    expect((await sponsorRaw(running, "device-overgas", op)).status).toBe(400)
  })

  it("rejects a smuggled second inner call at sponsor", async () => {
    const nameHash = keccak256(toBytes("namehash(smuggle.oxide.eth)"))
    const call = signupCall(nameHash)
    const op = buildUserOp({ sender: DUMMY_SENDER, nonce: 0n, callData: encodeExecuteBatch([call, call]) })
    expect((await sponsorRaw(running, "device-smuggle", op)).status).toBe(400)
  })

  it("rejects an empty batch at sponsor", async () => {
    const op = buildUserOp({ sender: DUMMY_SENDER, nonce: 0n, callData: encodeExecuteBatch([]) })
    expect((await sponsorRaw(running, "device-empty", op)).status).toBe(400)
  })

  it("rejects an expired sponsorship at relay", async () => {
    // A dedicated app with a 1s window so the sponsorship lapses in real time —
    // avoids manipulating the shared anvil clock (evm_increaseTime is permanent and
    // would expire later runs' fresh sponsorships).
    const shortWindow = await startApp({
      enabledServices: ["domain", "paymaster", "bundler"],
      l1RpcUrl: ANVIL_RPC_URL,
      factory: set.factory,
      paymaster: set.paymaster,
      bundlerPrivateKey: ANVIL_PRIVATE_KEYS.bundler,
      paymasterSignerPrivateKey: ANVIL_PRIVATE_KEYS.sponsor,
      paymasterValidityWindowSeconds: 1,
    })
    try {
      const device = makeDevice("device-expired", "expired")
      const nameHash = keccak256(toBytes("namehash(expired.oxide.eth)"))
      const { op } = await prepareSignupOp(shortWindow, device, nameHash)

      const sponsor = await sponsorRaw(shortWindow, device.keyId, op)
      expect(sponsor.status).toBe(200)
      const sponsoredOp = toPackedUserOp(sponsor.json.userOp)
      const signedOp: PackedUserOperation = {
        ...sponsoredOp,
        signature: encodeUserOpSignature(0n, webAuthnSign(device.r1Scalar, sponsor.json.userOpHash)),
      }

      // Let the 1s window lapse; the handleOps block is mined past validUntil, so the
      // account signature still verifies but the paymaster sig is expired -> revert.
      await new Promise((r) => setTimeout(r, 3000))
      expect((await bundleRaw(shortWindow, device.keyId, signedOp)).status).toBe(502)
    } finally {
      await shortWindow.shutdown()
    }
  })
})

// ── a1 bundler allowlist ─────────────────────────────────────────────────────
// OxidePaymaster._validatePaymasterUserOp reverts on `!$allowedBundler[tx.origin]`,
// so the bundler EOA must be allowlisted on the paymaster or every sponsored op
// reverts at validation. The startup preflight fails closed on this regardless of IS_TEST_MODE.

describe("a1 bundler allowlist (local anvil)", () => {
  // Funded paymaster whose signer is the sponsor (so sponsorship sigs still verify)
  // but whose sole allowlisted bundler is NOT the harness bundler EOA.
  let wrongPaymaster: Address

  beforeAll(async () => {
    wrongPaymaster = await deployFundedPaymaster(
      clients.deployerWallet,
      clients.publicClient,
      set.entryPoint,
      clients.accounts.sponsor.address,
      clients.accounts.domainOwner.address,
    )
  }, 120_000)

  const a1Config = (paymaster: Address, isTestMode: boolean): Partial<AccountServiceConfig> => ({
    IS_TEST_MODE: isTestMode,
    enabledServices: ["domain", "paymaster", "bundler"],
    l1RpcUrl: ANVIL_RPC_URL,
    factory: set.factory,
    paymaster,
    bundlerPrivateKey: ANVIL_PRIVATE_KEYS.bundler,
    paymasterSignerPrivateKey: ANVIL_PRIVATE_KEYS.sponsor,
  })

  it("a non-allowlisting paymaster reverts the relay at paymaster validation", async () => {
    // skipBundlerAllowlistPreflight lets the app boot against wrongPaymaster (prod fails closed
    // at startup); this exercises the on-chain revert a runtime de-allowlist would otherwise cause.
    const app = await startApp({ ...a1Config(wrongPaymaster, true), skipBundlerAllowlistPreflight: true })
    try {
      // Pin the cause: the relay's tx.origin (the harness bundler) is NOT allowlisted on
      // wrongPaymaster, so the only paymaster validation that can fail is the bundler check.
      expect(
        await isBundlerAllowlisted(clients.publicClient, wrongPaymaster, clients.accounts.bundler.address),
      ).toBe(false)
      const device = makeDevice("device-wrongbundler", "wrongbundler")
      const nameHash = keccak256(toBytes("namehash(wrongbundler.oxide.eth)"))
      const out = await onboardA1(app, device, nameHash)
      expect(out.bootstrap.status).toBe(200)
      expect(out.sponsor.status).toBe(200)
      expect(out.bundle.status).toBe(502)
    } finally {
      await app.shutdown()
    }
  })

  it("startup fails closed when the bundler isn't allowlisted", async () => {
    await expect(startApp(a1Config(wrongPaymaster, false))).rejects.toThrow(/not allowlisted/)
  })

  it("startup passes the preflight when the bundler is allowlisted", async () => {
    const app = await startApp(a1Config(set.paymaster, false))
    expect(app.baseUrl).toBeDefined()
    await app.shutdown()
  })

  it("runs the preflight regardless of IS_TEST_MODE (throws even in test mode)", async () => {
    await expect(startApp(a1Config(wrongPaymaster, true))).rejects.toThrow(/not allowlisted/)
  })
})
