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
import { Capsule } from "@aztec/stdlib/tx"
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

  // Helper: create L1 paylink via PaylinkService, send L1 message, and initialize
  async function createL1Paylink(opts: {
    senderHash: bigint
    emailhash: Fr
    fromClaimable: bigint
    untilClaimable: bigint
  }) {
    // First, compute the paylink address to send L1 message to it
    // We need to get the instance before sending the L1 message
    const { instance, secret, artifact } = await paylinkService.getContractInstance(
      DEFAULT_CONTRACTS.paylinkEmail,
      [DEPOSIT_AMOUNT, opts.emailhash, opts.fromClaimable, opts.untilClaimable, opts.senderHash],
      "deposit_l1",
    )

    await wallet.registerContract(instance, artifact, secret)
    console.log(`Paylink instance address: ${instance.address}`)
    console.log(`Paylink deployer: ${instance.deployer}`)

    const derivationIndex = 0n
    const { messageLeafIndex } = await sendL1Message({
      bridgeAddress,
      paylinkAddress: instance.address,
      portalEthAddress,
      amount: DEPOSIT_AMOUNT,
      derivationIndex,
    })

    console.log("Advancing blocks for message availability...")
    await advanceBlocks(wallet, contractService, adminAccount.getAddress(), 3)

    // Send deposit_l1 with capsule
    const L1_DEPOSIT_CAPSULE_SLOT = 0xd3b051a1n
    const capsule = new Capsule(instance.address, new Fr(L1_DEPOSIT_CAPSULE_SLOT), [
      new Fr(derivationIndex),
      new Fr(messageLeafIndex),
    ])

    const paylinkContract = Contract.at(instance.address, artifact, wallet)
    const constructorArgs = [
      DEPOSIT_AMOUNT,
      opts.emailhash,
      opts.fromClaimable,
      opts.untilClaimable,
      opts.senderHash,
    ]
    await paylinkContract.methods
      .deposit_l1(...constructorArgs)
      .with({ capsules: [capsule] })
      .send(await wallet.getDefaultSendOptions(adminAccount.getAddress()))

    return { instance, secret, paylinkContract }
  }

  // Helper: verify paylink token balance
  async function getPaylinkBalance(paylinkAddress: AztecAddress): Promise<bigint> {
    const tokenContract = Contract.at(tokenAddress, tokenArtifact, wallet)
    const balance = await tokenContract.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress, scopes: [paylinkAddress] })
    return BigInt(balance.toString())
  }

  // =============================================
  // L1 deposit -> L2 claim
  // =============================================

  it("L1 deposit -> L2 claim (claim_l2 transfers tokens on L2)", async () => {
    const emailhash = computeEmailHash(recipientEmail)

    const l1Sender = EthAddress.random()
    const senderHash = poseidon2Hash([BigInt(l1Sender.toString())])

    const { instance, secret } = await createL1Paylink({
      senderHash,
      emailhash,
      fromClaimable: BigInt(Math.floor(Date.now() / 1000)),
      untilClaimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
    })

    // Verify paylink has tokens
    expect(await getPaylinkBalance(instance.address)).toBe(DEPOSIT_AMOUNT)

    // Register paylink on receiver PXE
    const paylinkArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.paylinkEmail,
    )
    await receiverWallet.registerContract(instance, paylinkArtifact, secret)

    // For L1 paylinks, the note delivery is ONCHAIN_CONSTRAINED, so note consumption
    // differs from L2 paylinks — use direct contract call for claim
    const receiverPaylinkContract = Contract.at(instance.address, paylinkArtifact, receiverWallet)

    const processor = new (await import("../../../src/services/paylink")).EmailPaylinkProcessor()
    const jwtInput = await processor.prepareClaimInputs({
      provider: "google",
      jwt,
      nonce_preimage: googleNoncePreimage,
    })

    await receiverPaylinkContract.methods
      .claim_l2(jwtInput)
      .send(await receiverWallet.getDefaultSendOptions(recipientAccount.getAddress()))

    // Verify tokens transferred out of paylink
    expect(await getPaylinkBalance(instance.address)).toBe(0n)

    // Verify receiver got the tokens
    const receiverTokenService = await TokenService.create(receiverWallet, recipientAccount)
    const receiverBalance = await receiverTokenService.getPrivateBalance(
      tokenAddress,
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

    const { instance, secret } = await createL1Paylink({
      senderHash,
      emailhash,
      fromClaimable: BigInt(Math.floor(Date.now() / 1000)),
      untilClaimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
    })

    expect(await getPaylinkBalance(instance.address)).toBe(DEPOSIT_AMOUNT)

    // Register paylink on receiver PXE
    const paylinkArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.paylinkEmail,
    )
    await receiverWallet.registerContract(instance, paylinkArtifact, secret)

    // Claim via L1 (exits tokens through bridge to L1)
    const processor = new (await import("../../../src/services/paylink")).EmailPaylinkProcessor()
    const jwtInput = await processor.prepareClaimInputs({
      provider: "google",
      jwt,
      nonce_preimage: googleNoncePreimage,
    })
    const claimL1Recipient = EthAddress.random()

    const receiverPaylinkContract = Contract.at(instance.address, paylinkArtifact, receiverWallet)
    await receiverPaylinkContract.methods
      .claim_l1(jwtInput, claimL1Recipient)
      .send(await receiverWallet.getDefaultSendOptions(recipientAccount.getAddress()))

    // Verify tokens burned from paylink (bridge burns them for L1 exit)
    expect(await getPaylinkBalance(instance.address)).toBe(0n)
  }, 300_000)

  // =============================================
  // L1 deposit -> L1 refund pre-claim
  // =============================================

  it("L1 deposit -> L1 refund pre-claim (refund_pre_claim_l1)", async () => {
    const l1Recipient = EthAddress.random()
    const senderHash = poseidon2Hash([BigInt(l1Recipient.toString())])

    const { instance } = await createL1Paylink({
      senderHash,
      emailhash: Fr.random(),
      fromClaimable: BigInt(Math.floor(Date.now() / 1000) + 86400), // far future
      untilClaimable: BigInt(Math.floor(Date.now() / 1000) + 86500),
    })

    expect(await getPaylinkBalance(instance.address)).toBe(DEPOSIT_AMOUNT)

    // Refund during grace period (now < from_claimable) via direct contract call
    const paylinkArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.paylinkEmail,
    )
    const paylinkContract = Contract.at(instance.address, paylinkArtifact, wallet)
    await paylinkContract.methods
      .refund_pre_claim_l1(l1Recipient)
      .send(await wallet.getDefaultSendOptions(adminAccount.getAddress()))

    // Verify tokens burned (exited to L1 via bridge)
    expect(await getPaylinkBalance(instance.address)).toBe(0n)
  }, 300_000)

  // =============================================
  // L1 deposit -> L1 refund post-claim
  // =============================================

  it("L1 deposit -> L1 refund post-claim (refund_post_claim_l1)", async () => {
    const l1Recipient = EthAddress.random()
    const senderHash = poseidon2Hash([BigInt(l1Recipient.toString())])

    const { instance } = await createL1Paylink({
      senderHash,
      emailhash: Fr.random(),
      fromClaimable: 0n,
      untilClaimable: 1n, // expired -> allows post-claim refund
    })

    expect(await getPaylinkBalance(instance.address)).toBe(DEPOSIT_AMOUNT)

    // Refund after claim window expired (now > until_claimable)
    const paylinkArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.paylinkEmail,
    )
    const paylinkContract = Contract.at(instance.address, paylinkArtifact, wallet)
    await paylinkContract.methods
      .refund_post_claim_l1(l1Recipient)
      .send(await wallet.getDefaultSendOptions(adminAccount.getAddress()))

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

    const { instance } = await createL1Paylink({
      senderHash,
      emailhash: Fr.random(),
      fromClaimable: 0n,
      untilClaimable: 1n,
    })

    // Wrong recipient -> sender_hash won't match -> revert
    const paylinkArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.paylinkEmail,
    )
    const paylinkContract = Contract.at(instance.address, paylinkArtifact, wallet)
    await expect(
      paylinkContract.methods
        .refund_post_claim_l1(wrongL1Recipient)
        .send(await wallet.getDefaultSendOptions(adminAccount.getAddress())),
    ).rejects.toThrow()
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

    const { instance } = await createL1Paylink({
      senderHash,
      emailhash: Fr.random(),
      fromClaimable: 0n,
      untilClaimable: 1n,
    })

    const paylinkArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.paylinkEmail,
    )
    const paylinkContract = Contract.at(instance.address, paylinkArtifact, wallet)
    await expect(
      paylinkContract.methods
        .refund_post_claim_l2()
        .send(await wallet.getDefaultSendOptions(adminAccount.getAddress())),
    ).rejects.toThrow()
  }, 300_000)
})
