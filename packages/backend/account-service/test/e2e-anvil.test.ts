/**
 * Local-anvil e2e. Stands up the registration set on an external anvil and drives
 * the running service end-to-end against it.
 *
 * Proves the domain-signer path: domain.sign → the user self-submits `userSignup`
 * → the name is claimed on-chain.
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
  concat,
  createWalletClient,
  encodeFunctionData,
  http,
  keccak256,
  toBytes,
  zeroAddress,
} from "viem"
import { type PrivateKeyAccount, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  type PackedUserOperation,
  type R1PublicKeyArg,
  OxideAccountFactoryAbi,
  buildUserOp,
  encodeAddAuthKey,
  encodeExecuteBatch,
  encodeOxidePaymasterData,
  getPaymasterHash,
  packPaymasterAndData,
  encodeR1UserOpSignature,
  encodeSetData,
  encodeUpdateUserL2Address,
  encodeUserSignup,
  getAccountData,
  getAccountNonce,
  getAuthKeys,
  getUser,
  getUserOpHash,
  handleOps,
  predictAccountAddress,
  readUserAddress,
  signK1UserOpHash,
  userSignup,
  type UserArg,
} from "@oxide/l1-contracts"
import { XMTP_KV_KEY } from "@obsidion/core/oxide"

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
    feeFloors: {
      tipFloorWei: 2_000_000_000n,
      baseFeeMultiplierPct: 300n,
      userOpTipFloorWei: 1_000_000_000n,
      userOpMaxFeeFloorWei: 2_000_000_000n,
    },
    asyncEnabled: false,
    perOpMaxCostWei: 430_000_000_000_000_000n,
    signupQuotaPerDevice: 3,
    acceptedCredentials: ["app-attest"],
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
  /** The bootstrap EOA (CREATE2 salt). Signs the onboarding UserOp until its r1 key is installed; never funded. */
  bootstrap: PrivateKeyAccount
  r1Scalar: bigint
  r1Key: R1PublicKeyArg
}

/** A fresh device with a unique bootstrap EOA (so each onboards a distinct account). */
function makeDevice(keyId: string, seed: string): A1Device {
  const bootstrap = privateKeyToAccount(keccak256(toBytes(`bootstrap:${seed}`)))
  const r1Scalar = hashToScalar(`r1:${seed}`, P256_N)
  return { keyId, bootstrap, r1Scalar, r1Key: p256R1Key(r1Scalar) }
}

interface OnboardResult {
  account: Address
  deploy: { status: number; json: any }
  sponsor: { status: number; json: any }
  bundle: { status: number; json: any }
}

/**
 * The full a1 flow: deploy -> domain.sign -> build the k1-signed batched
 * `[userSignup, addAuthKey]` UserOp -> sponsor -> k1-sign with the bootstrap key ->
 * bundle. The op is signed BEFORE execution, when `authKeys` is still empty, so the
 * account validates it against the bootstrap key; the addAuthKey installs the r1 key
 * as that same op executes. `signBootstrap` overrides the signing key (bad-sig case).
 * `opts.extraCalls` appends trailing self-calls (e.g. the XMTP-binding setData publish)
 * and `opts.gas` overrides the batch gas, mirroring the mobile onboarding op.
 */
async function onboardA1(
  app: RunningApp,
  device: A1Device,
  nameHash: Hex,
  signBootstrap: PrivateKeyAccount = device.bootstrap,
  opts: {
    extraCalls?: (account: Address) => { target: Address; value: bigint; data: Hex }[]
    gas?: Parameters<typeof buildUserOp>[0]["gas"]
  } = {},
): Promise<OnboardResult> {
  const account = await predictAccountAddress(
    clients.publicClient,
    set.factory,
    device.bootstrap.address,
  )
  const deploy = await postJson(app.baseUrl, "/bundler/deploy", {
    keyId: device.keyId,
    bootstrap: device.bootstrap.address,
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
    { target: account, value: 0n, data: encodeAddAuthKey(device.r1Key, "0x") },
    ...(opts.extraCalls?.(account) ?? []),
  ])
  const nonce = await getAccountNonce(clients.publicClient, ENTRYPOINT, account)
  const op = buildUserOp({ sender: account, nonce, callData, gas: opts.gas })

  const sponsor = await postJson(app.baseUrl, "/paymaster/sponsor", {
    keyId: device.keyId,
    userOp: serializeUserOp(op),
  })

  const sponsoredOp: PackedUserOperation = toPackedUserOp(sponsor.json.userOp)
  const signedOp: PackedUserOperation = {
    ...sponsoredOp,
    signature: await signK1UserOpHash(signBootstrap, sponsor.json.userOpHash),
  }

  const bundle = await postJson(app.baseUrl, "/bundler/bundle", {
    keyId: device.keyId,
    userOp: serializeUserOp(signedOp),
  })

  return { account, deploy, sponsor, bundle }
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

/**
 * U6 — the post-migration self-heal: a sponsored, k1-signed `updateUserL2Address`
 * op (the `opAllowlist` update shape, U1; mirrors the wallet's
 * `runOxideL2AddressUpdate`, U2) sent from an already-onboarded account. Sponsor →
 * adopt the server's paymasterAndData → bootstrap-k1-sign → bundle.
 */
async function submitUpdateL2Address(
  app: RunningApp,
  device: A1Device,
  account: Address,
  l2Address: Hex,
  rollupVersion: bigint,
): Promise<{ status: number; json: any }> {
  const callData = encodeExecuteBatch([
    { target: set.registry, value: 0n, data: encodeUpdateUserL2Address(l2Address, rollupVersion) },
  ])
  const nonce = await getAccountNonce(clients.publicClient, ENTRYPOINT, account)
  const op = buildUserOp({ sender: account, nonce, callData })
  const sponsor = await postJson(app.baseUrl, "/paymaster/sponsor", {
    keyId: device.keyId,
    userOp: serializeUserOp(op),
  })
  if (sponsor.status !== 200) return sponsor
  const sponsoredOp: PackedUserOperation = toPackedUserOp(sponsor.json.userOp)
  // Post-onboarding the account has handed control to its r1 (passkey) key and no
  // longer validates the bootstrap k1 sig (AA24), so the update op is r1-signed —
  // exactly as a production wallet must sign it.
  const signedOp: PackedUserOperation = {
    ...sponsoredOp,
    signature: encodeR1UserOpSignature(0n, webAuthnSign(device.r1Scalar, sponsor.json.userOpHash)),
  }
  return postJson(app.baseUrl, "/bundler/bundle", {
    keyId: device.keyId,
    userOp: serializeUserOp(signedOp),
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

  it("sponsors updateUserL2Address post-onboarding — the resolver record flips rollup version + L2 address (U6)", async () => {
    const device = makeDevice("device-update", "updater")
    const nameHash = keccak256(toBytes("namehash(updater.oxide.eth)"))
    const out = await onboardA1(running, device, nameHash)
    expect(out.bundle.json.success).toBe(true)

    // The onboarded record starts at rollupVersion 1n / zero l2Address (userRecord).
    const before = await getUser(clients.publicClient, set.registry, out.account)
    expect(before.rollupVersion).toBe(1n)

    // The sponsored, k1-signed self-heal: opAllowlist accepts the update shape (U1),
    // and it lands end to end through sponsor → bundle without user L1 gas.
    const newL2 = `0x${"77".repeat(32)}` as Hex
    const newVersion = 3823881088n
    const res = await submitUpdateL2Address(running, device, out.account, newL2, newVersion)
    expect(res.status).toBe(200)
    expect(res.json.success).toBe(true)

    // The record now names the new rollup version + L2 address.
    const after = await getUser(clients.publicClient, set.registry, out.account)
    expect(after.rollupVersion).toBe(newVersion)
    expect(after.l2Address.toLowerCase()).toBe(newL2.toLowerCase())
  })

  it("sponsors a batched signup+addAuthKey onboarding — name claimed, r1 key installed, no L1 gas", async () => {
    const device = makeDevice("device-tracer", "tracer")
    const nameHash = keccak256(toBytes("namehash(tracer.oxide.eth)"))

    const out = await onboardA1(running, device, nameHash)
    expect(out.deploy.status).toBe(200)
    expect(out.sponsor.status).toBe(200)
    expect(out.bundle.status).toBe(200)
    expect(out.bundle.json.success).toBe(true)

    // Both effects of the 2-call batch landed atomically: name claimed AND the first
    // r1 key installed (handover complete).
    const stored = await getUser(clients.publicClient, set.registry, out.account)
    expect(stored.nameHash.toLowerCase()).toBe(nameHash.toLowerCase())
    const authKeys = await getAuthKeys(clients.publicClient, out.account)
    expect(authKeys.length).toBe(1)
    expect(authKeys[0].key.qx.toLowerCase()).toBe(device.r1Key.qx.toLowerCase())
    expect(await clients.publicClient.getBalance({ address: out.account })).toBe(0n)
  })

  it("sponsors the 3-call publish batch [userSignup, addAuthKey, setData] within the pinned 500k callGasLimit", async () => {
    const device = makeDevice("device-publish", "publish")
    const nameHash = keccak256(toBytes("namehash(publish.oxide.eth)"))
    // An 86-byte value stands in for the v1 XMTP envelope: on-chain setData stores raw bytes and does
    // not verify the signature, so this exercises the batch gas + atomic landing, not envelope validity.
    const binding = `0x${"cd".repeat(86)}` as Hex

    const out = await onboardA1(running, device, nameHash, device.bootstrap, {
      extraCalls: (account) => [
        { target: account, value: 0n, data: encodeSetData(XMTP_KV_KEY, binding) },
      ],
      gas: { callGasLimit: 500_000n },
    })
    expect(out.bundle.status).toBe(200)
    expect(out.bundle.json.success).toBe(true)

    // The atomic 3-call batch cleared the 500k callGasLimit the mobile onboarding op pins: name
    // claimed, r1 key installed, AND the binding published under the pinned XMTP key. An
    // under-provisioned limit would OOG-revert the whole batch, failing all three assertions.
    const stored = await getUser(clients.publicClient, set.registry, out.account)
    expect(stored.nameHash.toLowerCase()).toBe(nameHash.toLowerCase())
    expect((await getAuthKeys(clients.publicClient, out.account)).length).toBe(1)
    expect(
      (await getAccountData(clients.publicClient, out.account, XMTP_KV_KEY)).toLowerCase(),
    ).toBe(binding)
  })

  it("post-handover, an r1/WebAuthn-signed UserOp validates (the account accepts the installed key)", async () => {
    const device = makeDevice("device-handover", "handover")
    const nameHash = keccak256(toBytes("namehash(handover.oxide.eth)"))
    const out = await onboardA1(running, device, nameHash)
    expect(out.bundle.json.success).toBe(true)

    // The account now validates against its r1 key, not the bootstrap key. Fund it so
    // it can pay its own prefund (no paymaster), then relay an r1-signed self-call.
    await clients.deployerWallet.sendTransaction({
      account: clients.accounts.deployer,
      chain: foundry,
      to: out.account,
      value: 10n ** 17n,
    })
    const kvKey = keccak256(toBytes("handover-marker")) as Hex
    const kvValue = "0xabcd" as Hex
    const callData = encodeExecuteBatch([
      { target: out.account, value: 0n, data: encodeSetData(kvKey, kvValue) },
    ])
    const nonce = await getAccountNonce(clients.publicClient, ENTRYPOINT, out.account)
    const op = buildUserOp({ sender: out.account, nonce, callData })
    const userOpHash = await getUserOpHash(clients.publicClient, ENTRYPOINT, op)
    const signedOp: PackedUserOperation = {
      ...op,
      signature: encodeR1UserOpSignature(0n, webAuthnSign(device.r1Scalar, userOpHash)),
    }

    const bundlerWallet: WalletClient = createWalletClient({
      account: clients.accounts.bundler,
      chain: foundry,
      transport: http(ANVIL_RPC_URL),
    })
    const { receipt } = await handleOps(
      bundlerWallet,
      clients.publicClient,
      ENTRYPOINT,
      [signedOp],
      clients.accounts.bundler.address,
      { waitForReceipt: true },
    )
    expect(receipt?.status).toBe("success")
    expect((await getAccountData(clients.publicClient, out.account, kvKey)).toLowerCase()).toBe(
      kvValue,
    )
  })

  it("a deliberately-wrong bootstrap sig reverts the handleOps tx (no false success)", async () => {
    const device = makeDevice("device-badsig", "badsig")
    const nameHash = keccak256(toBytes("namehash(badsig.oxide.eth)"))
    // Sign the op with an unrelated bootstrap key -> the account's k1 check reverts validation.
    const wrongBootstrap = privateKeyToAccount(keccak256(toBytes("bootstrap:wrong")))
    const out = await onboardA1(running, device, nameHash, wrongBootstrap)
    expect(out.bundle.status).toBe(502)
  })

  it("a repeated deploy for the same bootstrap is idempotent (deployed:false, no revert)", async () => {
    const device = makeDevice("device-iddeploy", "iddeploy")
    const body = { keyId: device.keyId, bootstrap: device.bootstrap.address }
    const first = await postJson(running.baseUrl, "/bundler/deploy", body)
    expect(first.status).toBe(200)
    expect(first.json.deployed).toBe(true)
    const second = await postJson(running.baseUrl, "/bundler/deploy", body)
    expect(second.status).toBe(200)
    expect(second.json.deployed).toBe(false)
    expect(second.json.account).toBe(first.json.account)
  })

  it("refuses to sponsor a fresh name for a sender that already holds a user record", async () => {
    const device = makeDevice("device-rereg", "rereg")
    const first = await onboardA1(running, device, keccak256(toBytes("namehash(rereg.oxide.eth)")))
    expect(first.bundle.json.success).toBe(true)

    // Same (now-registered) account requesting a different name. userSignup would revert
    // UserAlreadyExists on-chain, so the sponsor must reject before reserving or signing.
    const otherName = keccak256(toBytes("namehash(rereg2.oxide.eth)"))
    const sign = await postJson(running.baseUrl, "/domain/sign", {
      keyId: device.keyId,
      nameHash: otherName,
      userAddress: first.account,
    })
    const callData = encodeExecuteBatch([
      {
        target: set.registry,
        value: 0n,
        data: encodeUserSignup(userRecord(otherName), {
          nonce: BigInt(sign.json.nonce),
          deadline: BigInt(sign.json.deadline),
          signature: sign.json.signature as Hex,
        }),
      },
    ])
    const nonce = await getAccountNonce(clients.publicClient, ENTRYPOINT, first.account)
    const op = buildUserOp({ sender: first.account, nonce, callData })
    const sponsor = await postJson(running.baseUrl, "/paymaster/sponsor", {
      keyId: device.keyId,
      userOp: serializeUserOp(op),
    })
    expect(sponsor.status).toBe(400)
  })
})

// ── a1 Tier-A negatives + ledger one-shot ───────────────────────────────────

/** deploy + domain.sign + build the userSignup op (unsigned, unsponsored). */
async function prepareSignupOp(
  app: RunningApp,
  device: A1Device,
  nameHash: Hex,
): Promise<{ account: Address; op: PackedUserOperation }> {
  const account = await predictAccountAddress(
    clients.publicClient,
    set.factory,
    device.bootstrap.address,
  )
  await postJson(app.baseUrl, "/bundler/deploy", {
    keyId: device.keyId,
    bootstrap: device.bootstrap.address,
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
    const op = buildUserOp({
      sender: DUMMY_SENDER,
      nonce: 0n,
      callData: encodeExecuteBatch([call, call]),
    })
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
        signature: await signK1UserOpHash(device.bootstrap, sponsor.json.userOpHash),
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
    const app = await startApp({
      ...a1Config(wrongPaymaster, true),
      skipBundlerAllowlistPreflight: true,
    })
    try {
      // Pin the cause: the relay's tx.origin (the harness bundler) is NOT allowlisted on
      // wrongPaymaster, so the only paymaster validation that can fail is the bundler check.
      expect(
        await isBundlerAllowlisted(
          clients.publicClient,
          wrongPaymaster,
          clients.accounts.bundler.address,
        ),
      ).toBe(false)
      const device = makeDevice("device-wrongbundler", "wrongbundler")
      const nameHash = keccak256(toBytes("namehash(wrongbundler.oxide.eth)"))
      const out = await onboardA1(app, device, nameHash)
      expect(out.deploy.status).toBe(200)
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

/**
 * Batched onboarding: fold account creation into the UserOp via ERC-4337 `initCode`, so the
 * EntryPoint creates the account and executes `userSignup` in ONE handleOps tx. Proves the chain
 * accepts it — EntryPoint v0.8's SenderCreator invoking our factory, and the paymaster validating
 * an op whose sender does not exist yet.
 */
// SKIPPED: not testable on this harness. `deployCanonicalEntryPoint` relocates the EntryPoint
// RUNTIME to the canonical address via anvil_setCode, but v0.8 creates its SenderCreator during
// the original deployment, bound to that original address. The relocated EntryPoint therefore
// calls a SenderCreator that rejects it ("AA97 should call from EntryPoint"). Every other e2e
// test deploys the account with a direct factory call, so none of them touch that path. Enabling
// this needs the canonical EntryPoint deployed (constructor run) at its address rather than etched.
describe.skip("initCode batching (local anvil)", () => {
  let running: RunningApp

  beforeAll(async () => {
    running = await startA1App()
  })

  it("creates the account AND claims the name in ONE handleOps tx (no separate deploy)", async () => {
    const device = makeDevice("device-initcode", "initcode")
    const nameHash = keccak256(toBytes("namehash(initcode.oxide.eth)"))
    const account = await predictAccountAddress(
      clients.publicClient,
      set.factory,
      device.bootstrap.address,
    )

    // Precondition: nothing deployed at the predicted address.
    const codeBefore = await clients.publicClient.getCode({ address: account })
    expect(codeBefore === undefined || codeBefore === "0x").toBe(true)

    const sign = await postJson(running.baseUrl, "/domain/sign", {
      keyId: device.keyId,
      nameHash,
      userAddress: account,
    })
    expect(sign.status).toBe(200)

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

    // The batch: factory ++ deploy(bootstrap). buildUserOp raises verificationGasLimit to 300k
    // for the init path on its own.
    const initCode = concat([
      set.factory,
      encodeFunctionData({
        abi: OxideAccountFactoryAbi,
        functionName: "deploy",
        args: [device.bootstrap.address],
      }),
    ])

    // Sponsor by hand: the service allowlist bans initCode by design, so this signs the paymaster
    // grant directly to isolate the on-chain question.
    const VGL = 100_000n
    const POGL = 50_000n
    const block = await clients.publicClient.getBlock({ blockTag: "latest" })
    const validUntil = block.timestamp + 3600n
    const stub = buildUserOp({
      sender: account,
      nonce: 0n,
      callData,
      initCode,
      paymasterAndData: packPaymasterAndData(
        set.paymaster,
        VGL,
        POGL,
        encodeOxidePaymasterData(validUntil, 0n),
      ),
    })
    const pmHash = await getPaymasterHash(clients.publicClient, set.paymaster, stub, validUntil, 0n)
    const sponsorSig = await clients.accounts.sponsor.signMessage({ message: { raw: pmHash } })
    const sponsored: PackedUserOperation = {
      ...stub,
      paymasterAndData: packPaymasterAndData(
        set.paymaster,
        VGL,
        POGL,
        encodeOxidePaymasterData(validUntil, 0n, sponsorSig),
      ),
    }

    const userOpHash = await getUserOpHash(clients.publicClient, ENTRYPOINT, sponsored)
    const signedOp: PackedUserOperation = {
      ...sponsored,
      signature: await signK1UserOpHash(device.bootstrap, userOpHash),
    }

    const bundlerWallet: WalletClient = createWalletClient({
      account: clients.accounts.bundler,
      chain: foundry,
      transport: http(ANVIL_RPC_URL),
    })
    const { receipt } = await handleOps(
      bundlerWallet,
      clients.publicClient,
      ENTRYPOINT,
      [signedOp],
      clients.accounts.bundler.address,
      { waitForReceipt: true },
    )

    expect(receipt?.status).toBe("success")
    // One tx did both: the account exists AND the Registry resolves the name to it.
    const codeAfter = await clients.publicClient.getCode({ address: account })
    expect(codeAfter).toBeDefined()
    expect(codeAfter).not.toBe("0x")
    expect((await readUserAddress(clients.publicClient, set.registry, nameHash)).toLowerCase()).toBe(
      account.toLowerCase(),
    )
  })
})
