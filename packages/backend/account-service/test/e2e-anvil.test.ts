/**
 * Local-anvil e2e. Stands up the registration set on an external anvil and drives
 * the running service end-to-end against it, in self mode (the anvil stand-in for
 * Pimlico: same routes, same wire shapes, our own paymaster + bundler EOA behind
 * them).
 *
 * Proves the domain-signer path (domain.sign → self-submitted `userSignup`) and
 * the a1 gasless path: one sponsored op whose `initCode` deploys the account and
 * whose batch claims the name, installs the r1 key, and publishes the XMTP
 * binding; then the sponsored `updateUserL2Address` self-heal.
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
  type R1PublicKeyArg,
  DUMMY_K1_SIGNATURE,
  buildUserOp,
  encodeAccountInitCode,
  encodeAddAuthKey,
  encodeExecuteBatch,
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
import { serializeUserOp } from "../src/services/userOp.js"
import {
  ANVIL_PRIVATE_KEYS,
  ANVIL_RPC_URL,
  type HarnessClients,
  type RegistrationSet,
  createHarnessClients,
  deployRegistrationSet,
} from "./harness/deployRegistrationSet.js"
import { domainOnlyConfig } from "./harness/config.js"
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
  const { app, shutdown } = await createApp(
    domainOnlyConfig({
      chainId: CHAIN_ID,
      registry: set.registry,
      domainOwnerPrivateKey: ANVIL_PRIVATE_KEYS.domainOwner,
      paymasterVerificationGasLimit: 200_000n,
      paymasterPostOpGasLimit: 100_000n,
      ...config,
    }),
  )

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

// secp256k1 generator. `userSignup` on-curve-validates the SIPA key
// (AccountRegistry `_isValidPublicKey`), so a zero point reverts the whole batch and
// every post-condition below reads as a gas failure. Which valid point is irrelevant here.
const VALID_K1_POINT = {
  x: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  y: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
}

/** A minimal valid UserArg: beyond the key, userSignup validates nameHash + the domainAuth. */
function userRecord(nameHash: Hex): UserArg {
  return {
    nameHash,
    l2Address: `0x${"00".repeat(32)}` as Hex,
    rollupVersion: 1n,
    publicKey: VALID_K1_POINT,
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

const RECEIPT_POLL_MS = 500
const RECEIPT_TIMEOUT_MS = 30_000

/** Polls POST /bundler/receipt until the op lands. */
async function waitForUserOpReceipt(
  app: RunningApp,
  userOpHash: Hex,
): Promise<{ txHash: Hex; success: boolean }> {
  const deadline = Date.now() + RECEIPT_TIMEOUT_MS
  while (Date.now() < deadline) {
    const { status, json } = await postJson(app.baseUrl, "/bundler/receipt", { userOpHash })
    expect(status).toBe(200)
    if (json.receipt) return json.receipt
    await new Promise((r) => setTimeout(r, RECEIPT_POLL_MS))
  }
  throw new Error(`userOp ${userOpHash} not included within ${RECEIPT_TIMEOUT_MS / 1000}s`)
}

/** Applies the sponsor-returned fields onto the locally-built op (what the client adopts). */
function adoptSponsorship(op: PackedUserOperation, sponsored: any): PackedUserOperation {
  return {
    ...op,
    accountGasLimits: sponsored.accountGasLimits as Hex,
    preVerificationGas: BigInt(sponsored.preVerificationGas),
    gasFees: sponsored.gasFees as Hex,
    paymasterAndData: sponsored.paymasterAndData as Hex,
  }
}

interface OnboardResult {
  account: Address
  sponsor: { status: number; json: any }
  bundle: { status: number; json: any }
  receipt: { txHash: Hex; success: boolean } | null
}

/**
 * The full a1 flow: domain.sign → build the k1-signed batched `[userSignup, addAuthKey]`
 * UserOp (with `initCode` when the account is not yet deployed — the op deploys it) →
 * sponsor → adopt the sponsored fields → k1-sign with the bootstrap key → bundle → poll
 * the receipt. The op is signed BEFORE execution, when `authKeys` is still empty, so the
 * account validates it against the bootstrap key; the addAuthKey installs the r1 key as
 * that same op executes. `signBootstrap` overrides the signing key (bad-sig case).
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
  const code = await clients.publicClient.getCode({ address: account })
  const deployed = code !== undefined && code !== "0x"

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
  const op = buildUserOp({
    sender: account,
    nonce,
    callData,
    gas: opts.gas,
    initCode: deployed ? undefined : encodeAccountInitCode(set.factory, device.bootstrap.address),
    signature: DUMMY_K1_SIGNATURE,
  })

  const sponsor = await postJson(app.baseUrl, "/paymaster/sponsor", {
    keyId: device.keyId,
    userOp: serializeUserOp(op),
  })
  if (sponsor.status !== 200) {
    return { account, sponsor, bundle: { status: 0, json: undefined }, receipt: null }
  }

  const sponsoredOp = adoptSponsorship(op, sponsor.json)
  const userOpHash = await getUserOpHash(clients.publicClient, ENTRYPOINT, sponsoredOp)
  const signedOp: PackedUserOperation = {
    ...sponsoredOp,
    signature: await signK1UserOpHash(signBootstrap, userOpHash),
  }

  const bundle = await postJson(app.baseUrl, "/bundler/bundle", {
    keyId: device.keyId,
    userOp: serializeUserOp(signedOp),
  })
  const receipt =
    bundle.status === 200 ? await waitForUserOpReceipt(app, bundle.json.userOpHash as Hex) : null

  return { account, sponsor, bundle, receipt }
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
 * U6 — the post-migration self-heal: a sponsored `updateUserL2Address` op (the
 * `opAllowlist` update shape, U1; mirrors the wallet's `runOxideL2AddressUpdate`, U2)
 * sent from an already-onboarded account. Sponsor → adopt the sponsored fields →
 * r1-sign → bundle → poll the receipt.
 */
async function submitUpdateL2Address(
  app: RunningApp,
  device: A1Device,
  account: Address,
  l2Address: Hex,
  rollupVersion: bigint,
): Promise<{ status: number; json: any; receipt: { txHash: Hex; success: boolean } | null }> {
  const callData = encodeExecuteBatch([
    { target: set.registry, value: 0n, data: encodeUpdateUserL2Address(l2Address, rollupVersion) },
  ])
  const nonce = await getAccountNonce(clients.publicClient, ENTRYPOINT, account)
  const op = buildUserOp({ sender: account, nonce, callData })
  const sponsor = await postJson(app.baseUrl, "/paymaster/sponsor", {
    keyId: device.keyId,
    userOp: serializeUserOp(op),
  })
  if (sponsor.status !== 200) return { ...sponsor, receipt: null }
  const sponsoredOp = adoptSponsorship(op, sponsor.json)
  const userOpHash = await getUserOpHash(clients.publicClient, ENTRYPOINT, sponsoredOp)
  // Post-onboarding the account has handed control to its r1 (passkey) key and no
  // longer validates the bootstrap k1 sig (AA24), so the update op is r1-signed —
  // exactly as a production wallet must sign it.
  const signedOp: PackedUserOperation = {
    ...sponsoredOp,
    signature: encodeR1UserOpSignature(0n, webAuthnSign(device.r1Scalar, userOpHash)),
  }
  const bundle = await postJson(app.baseUrl, "/bundler/bundle", {
    keyId: device.keyId,
    userOp: serializeUserOp(signedOp),
  })
  const receipt =
    bundle.status === 200 ? await waitForUserOpReceipt(app, bundle.json.userOpHash as Hex) : null
  return { ...bundle, receipt }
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
    expect(out.receipt?.success).toBe(true)

    // The onboarded record starts at rollupVersion 1n / zero l2Address (userRecord).
    const before = await getUser(clients.publicClient, set.registry, out.account)
    expect(before.rollupVersion).toBe(1n)

    // The sponsored, r1-signed self-heal: opAllowlist accepts the update shape (U1),
    // and it lands end to end through sponsor → bundle → receipt without user L1 gas.
    const newL2 = `0x${"77".repeat(32)}` as Hex
    const newVersion = 3823881088n
    const res = await submitUpdateL2Address(running, device, out.account, newL2, newVersion)
    expect(res.status).toBe(200)
    expect(res.receipt?.success).toBe(true)

    // The record now names the new rollup version + L2 address.
    const after = await getUser(clients.publicClient, set.registry, out.account)
    expect(after.rollupVersion).toBe(newVersion)
    expect(after.l2Address.toLowerCase()).toBe(newL2.toLowerCase())
  })

  it("one sponsored op deploys the account via initCode, claims the name, installs the r1 key — no L1 gas", async () => {
    const device = makeDevice("device-tracer", "tracer")
    const nameHash = keccak256(toBytes("namehash(tracer.oxide.eth)"))

    // Nothing exists at the predicted address before the op.
    const predicted = await predictAccountAddress(
      clients.publicClient,
      set.factory,
      device.bootstrap.address,
    )
    expect(await clients.publicClient.getCode({ address: predicted })).toBeUndefined()

    const out = await onboardA1(running, device, nameHash)
    expect(out.sponsor.status).toBe(200)
    expect(out.bundle.status).toBe(200)
    expect(out.receipt?.success).toBe(true)

    // All effects of the single op landed atomically: account deployed, name claimed,
    // AND the first r1 key installed (handover complete).
    const code = await clients.publicClient.getCode({ address: out.account })
    expect(code && code !== "0x").toBe(true)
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
    expect(out.receipt?.success).toBe(true)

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
    expect(out.receipt?.success).toBe(true)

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

  it("a deliberately-wrong bootstrap sig is refused at submit (no false success)", async () => {
    const device = makeDevice("device-badsig", "badsig")
    const nameHash = keccak256(toBytes("namehash(badsig.oxide.eth)"))
    // Sign the op with an unrelated bootstrap key -> the account's k1 check reverts validation.
    const wrongBootstrap = privateKeyToAccount(keccak256(toBytes("bootstrap:wrong")))
    const out = await onboardA1(running, device, nameHash, wrongBootstrap)
    expect(out.bundle.status).toBe(502)
  })

  it("reports a null receipt for an unknown userOpHash", async () => {
    const { status, json } = await postJson(running.baseUrl, "/bundler/receipt", {
      userOpHash: `0x${"ee".repeat(32)}`,
    })
    expect(status).toBe(200)
    expect(json.receipt).toBeNull()
  })
})

// ── a1 op-allowlist negatives ────────────────────────────────────────────────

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

describe("a1 op-allowlist negatives (local anvil)", () => {
  let running: RunningApp

  beforeAll(async () => {
    running = await startA1App()
  })

  afterAll(async () => {
    await running?.shutdown()
  })

  it("rejects a disallowed target at sponsor and re-rejects at submit", async () => {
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

  it("rejects an initCode that does not target our factory", async () => {
    const nameHash = keccak256(toBytes("namehash(badfactory.oxide.eth)"))
    const op = buildUserOp({
      sender: DUMMY_SENDER,
      nonce: 0n,
      callData: encodeExecuteBatch([signupCall(nameHash)]),
      initCode: encodeAccountInitCode(set.registry, DUMMY_SENDER),
    })
    expect((await sponsorRaw(running, "device-badfactory", op)).status).toBe(400)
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

  it("rejects an expired sponsorship at submit", async () => {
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
      const account = await predictAccountAddress(
        clients.publicClient,
        set.factory,
        device.bootstrap.address,
      )
      const sign = await postJson(shortWindow.baseUrl, "/domain/sign", {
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
      const op = buildUserOp({
        sender: account,
        nonce,
        callData,
        initCode: encodeAccountInitCode(set.factory, device.bootstrap.address),
        signature: DUMMY_K1_SIGNATURE,
      })

      const sponsor = await sponsorRaw(shortWindow, device.keyId, op)
      expect(sponsor.status).toBe(200)
      const sponsoredOp = adoptSponsorship(op, sponsor.json)
      const userOpHash = await getUserOpHash(clients.publicClient, ENTRYPOINT, sponsoredOp)
      const signedOp: PackedUserOperation = {
        ...sponsoredOp,
        signature: await signK1UserOpHash(device.bootstrap, userOpHash),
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
