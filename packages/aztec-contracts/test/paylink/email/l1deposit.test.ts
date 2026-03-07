/**
 * PaylinkEmail L1 deposit flows:
 *   - L1 deposit -> L2 claim (claim_l2 with JWT)
 *   - L1 deposit -> L1 claim (claim_l1 exits to bridge)
 *   - L1 deposit -> L1 refund pre-claim (refund_pre_claim_l1)
 *   - L1 deposit -> L1 refund post-claim (refund_post_claim_l1)
 *   - L1 deposit -> L1 refund fails with wrong recipient
 *   - L1 deposit -> L2 refund fails (cross-layer)
 *
 * Prerequisites: aztec start --local-network
 *
 * These tests deploy bridge + token, patch PaylinkEmail with real addresses,
 * send L1-to-L2 messages, and exercise deposit_l1 with capsule via PaylinkService.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest"
import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  setupTest,
  restoreFetch,
  createJwtPayload,
  setupJwtMocking,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  APPLE_AUD,
} from "../../utils"
import { patchAndCompilePaylinkEmail } from "../../utils/patchPaylinkEmail"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract, ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { TxHash } from "@aztec/stdlib/tx"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  TokenService,
} from "../../../src"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { EmailRegistryService } from "../../../src/services/EmailRegistryService"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { readFileSync } from "fs"
import { resolve } from "path"
import { createPublicClient, createWalletClient, http, getContract, decodeEventLog } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { createAztecNodeClient, AztecNode } from "@aztec/aztec.js/node"
import { InboxAbi, RollupAbi } from "@aztec/l1-artifacts"
import {
  computeRecipientHash,
  computeClaimContentHash,
  CONSTANT_SECRET_HASH,
} from "@obsidion/l1-bridge"
import { computeNonce } from "../../../src/email"
import { generateAppleSignInFixture } from "../../utils/appleJwtGenerator"
import { shouldProfile } from "../../utils/testFlags.js"

const profile = shouldProfile()

const DEPOSIT_AMOUNT = 1_000_000n
const L1_RPC_URL = "http://localhost:8545"
const L1_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const
const L1_CHAIN_ID = 31337n
const AZTEC_NODE_URL = "http://localhost:8080"

// ── Shared L1 helpers ──────────────────────────────────────────────────

async function sendL1Message(params: {
  bridgeAddress: AztecAddress
  paylinkAddress: AztecAddress
  portalEthAddress: EthAddress
  amount: bigint
  derivationIndex: bigint
}) {
  const l1Account = privateKeyToAccount(L1_PRIVATE_KEY)
  const l1WalletClient = createWalletClient({
    account: l1Account,
    chain: foundry,
    transport: http(L1_RPC_URL),
  })
  const l1PublicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })

  const aztecNode = createAztecNodeClient(AZTEC_NODE_URL)
  const nodeInfo = await aztecNode.getNodeInfo()
  const inboxAddress = nodeInfo.l1ContractAddresses.inboxAddress
  const rollupAddress = nodeInfo.l1ContractAddresses.rollupAddress

  const rollup = getContract({
    address: rollupAddress.toString() as `0x${string}`,
    abi: RollupAbi,
    client: l1PublicClient,
  })
  const rollupVersion = await rollup.read.getVersion()

  const recipientHash = computeRecipientHash(
    params.portalEthAddress.toString() as `0x${string}`,
    params.paylinkAddress.toString() as `0x${string}`,
    params.derivationIndex,
    L1_CHAIN_ID,
  )
  const contentHash = computeClaimContentHash(recipientHash, params.amount)

  const inbox = getContract({
    address: inboxAddress.toString() as `0x${string}`,
    abi: InboxAbi,
    client: l1WalletClient,
  })

  const txHash = await inbox.write.sendL2Message(
    [
      {
        actor: params.bridgeAddress.toString() as `0x${string}`,
        version: rollupVersion,
      },
      contentHash as `0x${string}`,
      CONSTANT_SECRET_HASH,
    ],
    { gas: 1_000_000n },
  )

  const txReceipt = await l1PublicClient.waitForTransactionReceipt({ hash: txHash })
  expect(txReceipt.status).toBe("success")

  const messageSentLogs = txReceipt.logs
    .filter((log) => log.address.toLowerCase() === inboxAddress.toString().toLowerCase())
    .map((log) => {
      try {
        return decodeEventLog({ abi: InboxAbi, data: log.data, topics: log.topics })
      } catch {
        return null
      }
    })
    .filter(
      (item): item is NonNullable<typeof item> =>
        item !== null && item.eventName === "MessageSent",
    )

  expect(messageSentLogs.length).toBe(1)
  const messageEvent = messageSentLogs[0]
  const msgHash = (messageEvent.args as any).hash as `0x${string}`
  const messageLeafIndex = (messageEvent.args as any).index as bigint

  console.log(`L1 message sent. Hash: ${msgHash}, leafIndex: ${messageLeafIndex}`)

  // Wait for L1-to-L2 message to sync on L2
  let synced = false
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    synced = await aztecNode.isL1ToL2MessageSynced(Fr.fromHexString(msgHash))
    if (synced) break
    await new Promise((r) => setTimeout(r, 2000))
  }
  console.log(`L1 message sync status: ${synced}`)

  return { msgHash, messageLeafIndex }
}

async function advanceBlocks(
  wallet: ObsidionWalletTest,
  contractService: ContractService,
  adminAddress: AztecAddress,
  count: number = 2,
) {
  const dummyArtifact = await contractService.getArtifactForContract("USDC")
  for (let i = 0; i < count; i++) {
    await Contract.deploy(
      wallet,
      dummyArtifact,
      [`DUM${i}`, `DUM${i}`, 9, adminAddress, adminAddress],
      "constructor_with_minter",
    ).send(await wallet.getDefaultSendOptions(adminAddress))
  }
}

// ── Tests ──────────────────────────────────────────────────────────────

describe("PaylinkEmail: L1 deposit flows", () => {
  let wallet: ObsidionWalletTest
  let adminAccount: BaseAccount
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let tokenAddress: AztecAddress
  let bridgeAddress: AztecAddress
  let bridgeArtifact: ContractArtifact
  let bridgeInstance: ContractInstanceWithAddress
  let restorePatch: (() => void) | undefined
  let portalEthAddress: EthAddress
  let tokenArtifact: ContractArtifact
  let tokenInstance: ContractInstanceWithAddress
  let emailRegistryAddress: AztecAddress
  let emailRegistryArtifact: ContractArtifact
  let emailRegistryInstance: ContractInstanceWithAddress
  let jwt: string
  let googleNoncePreimage: bigint
  let receiverWallet: ObsidionWalletTest
  let node: AztecNode
  let paylinkService: PaylinkService
  let receiverPaylinkService: PaylinkService
  let tokenService: TokenService

  const recipientEmail = "johnny@obsidion.xyz"

  beforeAll(async () => {
    const setup = await setupTest()
    wallet = setup.wallet
    adminAccount = setup.accounts[DEFAULT_ACCOUNT_INDEX]
    recipientAccount = setup.accounts[RECEIVER_ACCOUNT_INDEX]
    contractService = setup.contractService
    node = setup.node

    // JWT mocking must happen before email registry deploy (which fetches JWK keys)
    googleNoncePreimage = Fr.random().toBigInt()
    const googleNonce = computeNonce(
      googleNoncePreimage,
      recipientAccount.getAddress().toBigInt(),
    )
    const jwtPayload = createJwtPayload(recipientEmail, googleNonce)
    const appleNoncePreimage = Fr.random().toBigInt()
    const appleNonce = computeNonce(appleNoncePreimage, recipientAccount.getAddress().toBigInt())
    const generatedAppleFixture = generateAppleSignInFixture("test@apple.com", appleNonce)
    const { jwt: _jwt } = setupJwtMocking(jwtPayload, undefined, generatedAppleFixture.jwks)
    jwt = _jwt

    // L1 client setup
    const l1Account = privateKeyToAccount(L1_PRIVATE_KEY)
    portalEthAddress = EthAddress.fromString(l1Account.address)

    // 1. Deploy bridge
    bridgeArtifact = await contractService.getArtifactForContract("obsidionTokenBridge")
    const bridge = await Contract.deploy(wallet, bridgeArtifact, [
      adminAccount.getAddress(),
      portalEthAddress,
      new Fr(L1_CHAIN_ID),
    ]).send(await wallet.getDefaultSendOptions(adminAccount.getAddress()))
    bridgeAddress = bridge.address
    bridgeInstance = (await node.getContract(bridgeAddress)!) as ContractInstanceWithAddress

    // 2. Deploy token with bridge as minter
    tokenArtifact = await contractService.getArtifactForContract("USDC")
    const tokenContract = await Contract.deploy(
      wallet,
      tokenArtifact,
      ["USDC", "USDC", 9, bridgeAddress, adminAccount.getAddress()],
      "constructor_with_minter",
    ).send(await wallet.getDefaultSendOptions(adminAccount.getAddress()))
    tokenAddress = tokenContract.address
    tokenInstance = (await node.getContract(tokenAddress)!) as ContractInstanceWithAddress

    // 3. Set token on bridge
    const bridgeContract = Contract.at(bridgeAddress, bridgeArtifact, wallet)
    await bridgeContract.methods
      .set_token(tokenAddress)
      .send(await wallet.getDefaultSendOptions(adminAccount.getAddress()))

    // 4. Deploy email registry
    const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
    const emailRegistryService = new EmailRegistryService(
      wallet,
      adminAccount,
      BACKEND_URL,
      [GOOGLE_CLIENT_ID, APPLE_AUD],
      networkID.toString(),
    )
    const emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    emailRegistryArtifact = await contractService.getArtifactForContract("emailRegistry")
    emailRegistryInstance = (await node.getContract(
      emailRegistryAddress,
    )!) as ContractInstanceWithAddress

    // 5. Patch PaylinkEmail with actual addresses and recompile
    restorePatch = patchAndCompilePaylinkEmail({
      tokenBridgeAddress: bridgeAddress.toString(),
      tokenAddress: tokenAddress.toString(),
      emailRegistryAddress: emailRegistryAddress.toString(),
    })

    // Load fresh artifact
    const artifactJsonPath = resolve(
      __dirname,
      "../../../src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
    )
    const paylinkArtifactFresh = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkEmail, paylinkArtifactFresh)

    // Register token address so TokenService can find it
    await contractService.setContractAddress("USDC", tokenAddress)

    // Create PaylinkService for admin (sender/deployer of L1 paylinks)
    tokenService = await TokenService.create(wallet, adminAccount)
    paylinkService = new PaylinkService(
      wallet,
      adminAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
      undefined as any,
    )

    // 6. Set up receiver PXE
    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet

    // Register token, bridge, and email registry on receiver PXE
    await receiverWallet.pxe.registerContract({
      instance: tokenInstance,
      artifact: tokenArtifact,
    })
    await receiverWallet.pxe.registerContract({
      instance: bridgeInstance,
      artifact: bridgeArtifact,
    })
    await receiverWallet.pxe.registerContract({
      instance: emailRegistryInstance,
      artifact: emailRegistryArtifact,
    })
    await receiverWallet.setAccounts([recipientAccount])

    // Create receiver PaylinkService for claims
    const receiverTokenService = await TokenService.create(receiverWallet, recipientAccount)
    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      emailRegistryAddress,
    )
  }, 600_000)

  afterAll(() => {
    restoreFetch()
    if (restorePatch) restorePatch()
  })

  // Helper: compute email commitment hash
  function computeEmailHash(email: string): Fr {
    const emailBytes = new Uint8Array(64)
    const encoded = new TextEncoder().encode(email)
    emailBytes.set(encoded)
    const emailFields = Array.from(emailBytes).map((b) => BigInt(b))
    return new Fr(poseidon2Hash(emailFields))
  }

  // Helper: create L1 paylink via PaylinkService
  async function createL1Paylink(opts: {
    senderHash: bigint
    emailhash: Fr
    fromClaimable: bigint
    untilClaimable: bigint
  }) {
    // 1. Pre-compute paylink instance (need address for L1 message)
    const constructorArgs = [
      DEPOSIT_AMOUNT,
      opts.emailhash,
      opts.fromClaimable,
      opts.untilClaimable,
      opts.senderHash,
    ]
    const precomputed = await paylinkService.getContractInstance(
      DEFAULT_CONTRACTS.paylinkEmail,
      constructorArgs,
      "deposit_l1",
    )
    await wallet.registerContract(precomputed.instance, precomputed.artifact, precomputed.secret)

    console.log(`Paylink instance address: ${precomputed.instance.address}`)

    // 2. Send L1 message targeting the paylink address
    const derivationIndex = 0n
    const { messageLeafIndex } = await sendL1Message({
      bridgeAddress,
      paylinkAddress: precomputed.instance.address,
      portalEthAddress,
      amount: DEPOSIT_AMOUNT,
      derivationIndex,
    })

    // 3. Advance blocks for message availability
    console.log("Advancing blocks for message availability...")
    await advanceBlocks(wallet, contractService, adminAccount.getAddress(), 3)

    // 4. Deploy paylink via PaylinkService with pre-computed instance
    const createResult = await paylinkService.createL1PaylinkContract(
      {
        amount: DEPOSIT_AMOUNT,
        hash: opts.emailhash,
        token: tokenAddress,
        from_claimable: opts.fromClaimable,
        until_claimable: opts.untilClaimable,
        sender_hash: new Fr(opts.senderHash),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { derivationIndex, messageLeafIndex },
      { precomputed, profile },
    )
    await createResult.txHash
    const { paylinkParams } = await createResult.txPromise

    return { paylinkParams, instance: precomputed.instance, secret: precomputed.secret }
  }

  // Helper: verify paylink token balance
  async function getPaylinkBalance(paylinkAddress: AztecAddress): Promise<bigint> {
    const tokenContract = Contract.at(tokenAddress, tokenArtifact, wallet)
    const balance = await tokenContract.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress, scopes: [paylinkAddress] })
    return BigInt(balance.toString())
  }

  // Helper: register paylink on receiver PXE and return receiver PaylinkService
  async function registerPaylinkOnReceiver(
    instance: ContractInstanceWithAddress,
    secret: Fr,
  ) {
    const paylinkArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.paylinkEmail,
    )
    await receiverWallet.registerContract(instance, paylinkArtifact, secret)
  }

  // =============================================
  // L1 deposit -> L2 claim
  // =============================================

  it("L1 deposit -> L2 claim (claim_l2 transfers tokens on L2)", async () => {
    const emailhash = computeEmailHash(recipientEmail)

    const l1Sender = EthAddress.random()
    const senderHash = poseidon2Hash([BigInt(l1Sender.toString())])

    const { paylinkParams, instance, secret } = await createL1Paylink({
      senderHash,
      emailhash,
      fromClaimable: BigInt(Math.floor(Date.now() / 1000)),
      untilClaimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
    })

    // Verify paylink has tokens
    expect(await getPaylinkBalance(instance.address)).toBe(DEPOSIT_AMOUNT)

    // Verify not claimed
    const isClaimedBefore = await paylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimedBefore).toBe(false)

    // Register paylink on receiver PXE
    await registerPaylinkOnReceiver(instance as ContractInstanceWithAddress, secret)

    // Claim via PaylinkService
    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams,
      {
        provider: "google",
        jwt,
        nonce_preimage: googleNoncePreimage,
      },
      { profile },
    )
    await claimResult.txHash
    await claimResult.txPromise

    // Verify tokens transferred out of paylink
    expect(await getPaylinkBalance(instance.address)).toBe(0n)

    // Verify claimed after claim
    const isClaimedAfter = await paylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimedAfter).toBe(true)

    // Verify receiver got the tokens
    const receiverTokenService = await TokenService.create(receiverWallet, recipientAccount)
    const receiverBalance = await receiverTokenService.getPrivateBalance(
      recipientAccount,
    )
    expect(receiverBalance).toBeGreaterThanOrEqual(Number(DEPOSIT_AMOUNT))
  }, 300_000)

  // =============================================
  // L1 deposit -> L1 claim
  // =============================================

  it("L1 deposit -> L1 claim (claim_l1 exits tokens back to L1)", async () => {
    const emailhash = computeEmailHash(recipientEmail)

    const l1Sender = EthAddress.random()
    const senderHash = poseidon2Hash([BigInt(l1Sender.toString())])

    const { paylinkParams, instance, secret } = await createL1Paylink({
      senderHash,
      emailhash,
      fromClaimable: BigInt(Math.floor(Date.now() / 1000)),
      untilClaimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
    })

    expect(await getPaylinkBalance(instance.address)).toBe(DEPOSIT_AMOUNT)

    // Register paylink on receiver PXE
    await registerPaylinkOnReceiver(instance as ContractInstanceWithAddress, secret)

    // Claim via PaylinkService with bridgeParams (L1 exit)
    const claimL1Recipient = EthAddress.random()
    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams,
      {
        provider: "google",
        jwt,
        nonce_preimage: googleNoncePreimage,
      },
      {
        profile,
        bridgeParams: {
          tokenBridgeAddress: bridgeAddress,
          l1ChainId: L1_CHAIN_ID,
          l1Recipient: claimL1Recipient,
          portal: portalEthAddress,
        },
      },
    )
    await claimResult.txHash
    await claimResult.txPromise

    // Verify tokens burned from paylink (bridge burns them for L1 exit)
    expect(await getPaylinkBalance(instance.address)).toBe(0n)
  }, 300_000)

  // =============================================
  // L1 deposit -> L1 refund pre-claim
  // =============================================

  it("L1 deposit -> L1 refund pre-claim (refund_pre_claim_l1)", async () => {
    const l1Recipient = EthAddress.random()
    const senderHash = poseidon2Hash([BigInt(l1Recipient.toString())])

    const { paylinkParams, instance } = await createL1Paylink({
      senderHash,
      emailhash: Fr.random(),
      fromClaimable: BigInt(Math.floor(Date.now() / 1000) + 86400), // far future
      untilClaimable: BigInt(Math.floor(Date.now() / 1000) + 86500),
    })

    expect(await getPaylinkBalance(instance.address)).toBe(DEPOSIT_AMOUNT)

    // Refund via PaylinkService (grace period, L1 recipient)
    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      true, // grace period
      { profile, l1Recipient },
    )
    await refundResult.txHash
    await refundResult.txPromise

    // Verify tokens burned (exited to L1 via bridge)
    expect(await getPaylinkBalance(instance.address)).toBe(0n)
  }, 300_000)

  // =============================================
  // L1 deposit -> L1 refund post-claim
  // =============================================

  it("L1 deposit -> L1 refund post-claim (refund_post_claim_l1)", async () => {
    const l1Recipient = EthAddress.random()
    const senderHash = poseidon2Hash([BigInt(l1Recipient.toString())])

    const { paylinkParams, instance } = await createL1Paylink({
      senderHash,
      emailhash: Fr.random(),
      fromClaimable: 0n,
      untilClaimable: 1n, // expired -> allows post-claim refund
    })

    expect(await getPaylinkBalance(instance.address)).toBe(DEPOSIT_AMOUNT)

    // Refund via PaylinkService (post-claim, L1 recipient)
    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      false, // post-claim
      { profile, l1Recipient },
    )
    await refundResult.txHash
    await refundResult.txPromise

    // Verify tokens burned (exited to L1 via bridge)
    expect(await getPaylinkBalance(instance.address)).toBe(0n)
  }, 300_000)

  // =============================================
  // L1 refund fails with wrong L1 recipient
  // =============================================

  it("L1 deposit -> L1 refund fails with wrong L1 recipient", async () => {
    const l1Recipient = EthAddress.random()
    const wrongL1Recipient = EthAddress.random()
    const senderHash = poseidon2Hash([BigInt(l1Recipient.toString())])

    const { paylinkParams } = await createL1Paylink({
      senderHash,
      emailhash: Fr.random(),
      fromClaimable: 0n,
      untilClaimable: 1n,
    })

    // Wrong recipient -> sender_hash won't match -> revert
    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      false,
      { profile, l1Recipient: wrongL1Recipient },
    )
    await expect(refundResult.txPromise).rejects.toThrow()
  }, 300_000)

  // =============================================
  // L1 deposit -> L2 refund (cross-layer failure)
  // =============================================

  it("L1 deposit -> L2 refund fails (sender_hash is L1 address, not L2 msg_sender)", async () => {
    // deposit_l1 sets sender_hash = Poseidon2::hash([l1_recipient], 1)
    // refund_post_claim_l2 checks: Poseidon2::hash([msg_sender.to_field()], 1) == note.sender_hash
    // Since msg_sender is an AztecAddress and sender_hash was derived from an EthAddress,
    // they will never match — this is by design.
    const l1Recipient = EthAddress.random()
    const senderHash = poseidon2Hash([BigInt(l1Recipient.toString())])

    const { paylinkParams } = await createL1Paylink({
      senderHash,
      emailhash: Fr.random(),
      fromClaimable: 0n,
      untilClaimable: 1n,
    })

    // L2 refund should fail — sender_hash from deposit_l1 won't match L2 msg_sender
    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      false, // post-claim
      { profile },
    )
    await expect(refundResult.txPromise).rejects.toThrow()
  }, 300_000)
})
