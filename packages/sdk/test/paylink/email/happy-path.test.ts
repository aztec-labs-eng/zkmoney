/**
 * PaylinkEmail deposit flows:
 *   - deposit -> claim (Google JWT)
 *   - deposit -> claim (Apple JWT)
 *   - deposit -> refund pre-claim (refund_pre_claim)
 *   - deposit -> refund post-claim (refund_post_claim)
 *
 * Prerequisites: aztec start (sandbox only)
 *
 * Note: PaylinkEmail has hardcoded TOKEN_ADDRESS.
 * We must deploy a token, patch the contract source with real addresses,
 * recompile, and use the fresh artifact.
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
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
import { ContractService, DEFAULT_CONTRACTS, TokenService, TokenBridgeService } from "../../../src"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { EmailRegistryServer } from "../../../../backend/email-registry/src/services/EmailRegistryServer"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { generateAppleSignInFixture } from "../../utils/appleJwtGenerator"
import { computeNonce, PublicKeyRegistry } from "../../../src/email"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { shouldProfile } from "../../utils/testFlags.js"
import { inspectTransaction } from "../../utils/txInspector.js"
import {
  writeBenchmarkReport,
  BenchmarkEntry,
  profileStepsFor,
} from "../../utils/benchmarkReporter.js"

const profile = shouldProfile()

describe("PaylinkEmail: deposit flows", () => {
  const benchmarkResults: BenchmarkEntry[] = []
  let wallet: ObsidionWalletTest
  let deployerAccount: BaseAccount
  let senderAccount: BaseAccount
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let token: AztecAddress
  let tokenService: TokenService
  let node: AztecNode
  let paylinkService: PaylinkService
  let emailRegistryAddress: AztecAddress
  let receiverWallet: ObsidionWalletTest
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let emailRegistryInstance: ContractInstanceWithAddress
  let emailRegistryArtifact: ContractArtifact
  let jwt: string
  let generatedAppleFixture: ReturnType<typeof generateAppleSignInFixture>
  let googleNoncePreimage: bigint
  let appleNoncePreimage: bigint
  let restorePatch: (() => void) | undefined

  const recipientEmail = "johnny@obsidion.xyz"

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
    } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
    senderAccount = _accounts[SENDER_ACCOUNT_INDEX]
    recipientAccount = _accounts[RECEIVER_ACCOUNT_INDEX]
    contractService = _contractService
    node = _wallet.node

    // Generate nonce preimages and compute nonces bound to recipientAccount's address
    googleNoncePreimage = Fr.random().toBigInt()
    appleNoncePreimage = Fr.random().toBigInt()
    const googleNonce = computeNonce(googleNoncePreimage, recipientAccount.getAddress().toBigInt())
    const appleNonce = computeNonce(appleNoncePreimage, recipientAccount.getAddress().toBigInt())

    // Create JWT payloads with nonces bound to recipientAccount
    const jwtPayload = createJwtPayload(recipientEmail, googleNonce)
    generatedAppleFixture = generateAppleSignInFixture("test@apple.com", appleNonce)

    const { jwt: _jwt } = setupJwtMocking(jwtPayload, undefined, generatedAppleFixture.jwks)
    jwt = _jwt

    tokenService = await TokenService.create(wallet, senderAccount, "USDC")
    const bridgeService = await TokenBridgeService.create(wallet, senderAccount, tokenService)

    // Deploy bridge first (it will be the minter)
    const bridge = await bridgeService.deployBridge(
      senderAccount.getAddress(),
      EthAddress.ZERO,
      0n,
      { deployerAccount: senderAccount },
    )

    const tokenContract = await tokenService.deployToken("USDC", "USDC", 9, {
      minter: bridge.address,
      deployerAccount: senderAccount,
    })
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract("USDC")
    tokenInstance = (await node.getContract(token)!) as ContractInstanceWithAddress

    // Set token on bridge
    await bridgeService.setToken(tokenContract.address, { userAccount: senderAccount })

    // Deploy email registry via server
    const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
    const emailRegistryServer = new EmailRegistryServer(
      // @ts-ignore
      wallet,
      deployerAccount,
      networkID.toString(),
      contractService,
    )
    const emailRegistryContract = await emailRegistryServer.deployEmailRegistryAndInitialize(
      GOOGLE_CLIENT_ID,
    )
    emailRegistryAddress = emailRegistryContract.address
    emailRegistryArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.emailRegistry,
    )
    emailRegistryInstance = (await node.getContract(
      emailRegistryAddress,
    )!) as ContractInstanceWithAddress
    await emailRegistryServer.addAudToContract(APPLE_AUD)
    // Add Google public keys
    const pkr = new PublicKeyRegistry()
    const publicKeys = await pkr.getPublicKeys()
    for (const key of publicKeys) {
      await emailRegistryServer.addJWK(BigInt(key.jwk_id!))
    }

    // Patch PaylinkEmail with actual token + registry addresses and recompile
    restorePatch = await patchAndCompilePaylinkEmail({
      tokenAddress: token.toString(),
      emailRegistryAddress: emailRegistryAddress.toString(),
    })

    // Load fresh artifact from disk (bypasses vitest's cached static import)
    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkEmail, freshArtifact)

    await wallet.setAccounts([senderAccount])

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
    )

    // Set up receiver PXE
    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(receiverWallet, recipientAccount, "USDC")
    await receiverWallet.pxe.registerContract({
      instance: tokenInstance,
      artifact: tokenArtifact,
    })
    await receiverWallet.pxe.registerContract({
      instance: emailRegistryInstance,
      artifact: emailRegistryArtifact,
    })
    await receiverWallet.setAccounts([recipientAccount])

    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      emailRegistryAddress,
    )

    // Mint tokens for the sender via bridge drip (human-readable amount)
    const dripTx = await bridgeService.dripToken("1000", {
      userAccount: senderAccount,
    })
    await dripTx.txPromise
  }, 600_000)

  afterAll(() => {
    restoreFetch()
    if (restorePatch) restorePatch()
    if (benchmarkResults.length > 0) {
      writeBenchmarkReport(benchmarkResults, "paylink-email-benchmark")
    }
  })

  // =============================================
  // deposit -> claim
  // =============================================

  it("deposit -> claim (Google JWT)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: 0n, // well in the past - avoid sandbox timing race
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile },
    )

    benchmarkResults.push({
      flowName: "paylink-email",
      functionName: "deposit (google)",
      txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
      ...profileStepsFor(paylinkService, profile),
    })

    // Verify not claimed
    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimed).toBe(false)

    // Claim via L2
    const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams,
      {
        provider: "google",
        jwt: jwt,
        nonce_preimage: googleNoncePreimage,
      },
      { profile },
    )
    await claimResult.txHash
    await claimResult.txPromise

    benchmarkResults.push({
      flowName: "paylink-email",
      functionName: "claim (google)",
      txInspection: await inspectTransaction(
        new TxHash(Fr.fromString((await claimResult.txPromise).txHash)),
        node,
      ),
      ...profileStepsFor(receiverPaylinkService, profile),
    })

    const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)

    // Verify claimed after claim
    const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimedAfter).toBe(true)
  })

  it("deposit -> claim (Apple JWT)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: "test@apple.com",
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: 0n, // well in the past - avoid sandbox timing race
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile },
    )

    benchmarkResults.push({
      flowName: "paylink-email",
      functionName: "deposit (apple)",
      txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
      ...profileStepsFor(paylinkService, profile),
    })

    const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams,
      {
        provider: "apple",
        jwt: generatedAppleFixture.fixture.identityToken,
        authorizationCode: generatedAppleFixture.fixture.authorizationCode,
        nonce_preimage: appleNoncePreimage,
      },
      { profile },
    )
    await claimResult.txHash
    await claimResult.txPromise

    benchmarkResults.push({
      flowName: "paylink-email",
      functionName: "claim (apple)",
      txInspection: await inspectTransaction(
        new TxHash(Fr.fromString((await claimResult.txPromise).txHash)),
        node,
      ),
      ...profileStepsFor(receiverPaylinkService, profile),
    })

    const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  })

  // =============================================
  // deposit -> refund pre-claim (now < from_claimable)
  // =============================================

  it("deposit -> refund pre-claim (grace period)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    // Set claim window far in the future so we're in the grace period
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86500),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile },
    )

    benchmarkResults.push({
      flowName: "paylink-email",
      functionName: "deposit (refund_pre_claim)",
      txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
      ...profileStepsFor(paylinkService, profile),
    })

    const balanceBefore = await tokenService.getBalance(senderAccount)

    // Refund during grace period (gracePeriod = true -> refund_pre_claim)
    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      true, // grace period
      { profile },
    )
    await refundResult.txHash
    await refundResult.txPromise

    benchmarkResults.push({
      flowName: "paylink-email",
      functionName: "refund_pre_claim",
      txInspection: await inspectTransaction(
        new TxHash(Fr.fromString((await refundResult.txPromise).txHash)),
        node,
      ),
      ...profileStepsFor(paylinkService, profile),
    })

    const balanceAfter = await tokenService.getBalance(senderAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  })

  // =============================================
  // deposit -> refund post-claim (now > until_claimable)
  // =============================================

  it("deposit -> refund post-claim (claim window expired)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    // Set claim window in the past so it's already expired
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: 0n,
        until_claimable: 1n,
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile },
    )

    benchmarkResults.push({
      flowName: "paylink-email",
      functionName: "deposit (refund_post_claim)",
      txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
      ...profileStepsFor(paylinkService, profile),
    })

    const balanceBefore = await tokenService.getBalance(senderAccount)

    // Refund after claim window expired (gracePeriod = false -> refund_post_claim)
    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      false, // post-claim
      { profile },
    )
    await refundResult.txHash
    await refundResult.txPromise

    benchmarkResults.push({
      flowName: "paylink-email",
      functionName: "refund_post_claim",
      txInspection: await inspectTransaction(
        new TxHash(Fr.fromString((await refundResult.txPromise).txHash)),
        node,
      ),
      ...profileStepsFor(paylinkService, profile),
    })

    const balanceAfter = await tokenService.getBalance(senderAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  })
})
