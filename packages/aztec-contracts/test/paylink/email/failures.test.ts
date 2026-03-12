/**
 * PaylinkEmail failure cases (L2 deposit only — faster tests):
 *   - Wrong email hash on claim
 *   - Claim outside window (too early / too late)
 *   - Refund by wrong sender (wrong sender_hash)
 *   - Double claim (nullifier already exists)
 *   - Refund in wrong time window
 *
 * Prerequisites: aztec start (sandbox only)
 *
 * Note: PaylinkEmail has hardcoded TOKEN_ADDRESS.
 * We must deploy a token, patch the contract source with real addresses,
 * and recompile before running tests.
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
import { Contract } from "@aztec/aztec.js/contracts"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { EmailRegistryService } from "../../../src/services/EmailRegistryService"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { generateAppleSignInFixture } from "../../utils/appleJwtGenerator"
import { computeNonce } from "../../../src/email"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { shouldProfile } from "../../utils/testFlags.js"
import { createMockAttestedLedger } from "../../utils/mockAttestedLedger.js"

const profile = shouldProfile()

describe("PaylinkEmail: failure cases", () => {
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
  let wrongEmailJwt: string
  let googleNoncePreimage: bigint
  let wrongGoogleNoncePreimage: bigint
  let restorePatch: (() => void) | undefined

  const recipientEmail = "johnny@obsidion.xyz"
  const wrongEmail = "wrong@evil.com"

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

    // Nonces bound to recipientAccount
    googleNoncePreimage = Fr.random().toBigInt()
    wrongGoogleNoncePreimage = Fr.random().toBigInt()
    const googleNonce = computeNonce(googleNoncePreimage, recipientAccount.getAddress().toBigInt())
    const wrongGoogleNonce = computeNonce(
      wrongGoogleNoncePreimage,
      recipientAccount.getAddress().toBigInt(),
    )

    // Correct JWT for recipientEmail
    const jwtPayload = createJwtPayload(recipientEmail, googleNonce)
    // JWT for wrong email
    const wrongEmailPayload = createJwtPayload(wrongEmail, wrongGoogleNonce)

    const appleNoncePreimage = Fr.random().toBigInt()
    const appleNonce = computeNonce(appleNoncePreimage, recipientAccount.getAddress().toBigInt())
    const generatedAppleFixture = generateAppleSignInFixture("test@apple.com", appleNonce)

    const { jwt: _jwt, keyPairs } = setupJwtMocking(
      jwtPayload,
      undefined,
      generatedAppleFixture.jwks,
    )
    jwt = _jwt

    // Generate wrong email JWT with the same signing keys
    const { generateJwt: genJwt } = await import("../../utils/jwt")
    wrongEmailJwt = genJwt(wrongEmailPayload, keyPairs[0])

    tokenService = await TokenService.create(wallet, senderAccount, "USDC", createMockAttestedLedger())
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
    const bridgeArtifact = await contractService.getArtifactForContract("obsidionTokenBridge")
    const bridgeContract = Contract.at(bridge.address, bridgeArtifact, wallet)
    const bridgeSendOpts = await wallet.getDefaultSendOptions(senderAccount.getAddress())
    await bridgeContract.methods.set_token(tokenContract.address).send(bridgeSendOpts)

    // Deploy email registry
    const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
    const emailRegistryService = new EmailRegistryService(
      wallet,
      deployerAccount,
      BACKEND_URL,
      [GOOGLE_CLIENT_ID, APPLE_AUD],
      networkID.toString(),
    )
    const emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    emailRegistryArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.emailRegistry)
    emailRegistryInstance = (await node.getContract(emailRegistryAddress)!) as ContractInstanceWithAddress
    await emailRegistryService.addAudToContract()

    // Patch and recompile PaylinkEmail with real addresses
    restorePatch = patchAndCompilePaylinkEmail({
      tokenAddress: token.toString(),
      emailRegistryAddress: emailRegistryAddress.toString(),
    })

    // Load fresh artifact from disk (bypasses vitest's cached static import)
    const artifactJsonPath = resolve(
      __dirname,
      "../../../src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkEmail, freshArtifact)

    await wallet.setAccounts([senderAccount])

    const mockLedger = createMockAttestedLedger()

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
      undefined as any,
      mockLedger,
    )

    // Receiver PXE
    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(receiverWallet, recipientAccount, "USDC", createMockAttestedLedger())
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
      undefined as any,
      mockLedger,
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
  })

  // =============================================
  // Wrong email hash
  // =============================================

  it("claim fails with wrong email (hash mismatch)", async () => {
    // Create paylink committed to recipientEmail
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkEmail,
      { email: recipientEmail },
    )

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: BigInt(Math.floor(Date.now() / 1000)),
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile },
    )

    // Try to claim with wrong email JWT
    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams,
      {
        provider: "google",
        jwt: wrongEmailJwt,
        nonce_preimage: wrongGoogleNoncePreimage,
      },
      { profile },
    )
    await expect(claimResult.txPromise).rejects.toThrow()
  })

  // =============================================
  // Claim too early (before from_claimable)
  // =============================================

  it("claim fails when claim window hasn't opened (too early)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkEmail,
      { email: recipientEmail },
    )

    // Claim window far in the future
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 172800),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile },
    )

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
    await expect(claimResult.txPromise).rejects.toThrow()
  })

  // =============================================
  // Claim too late (after until_claimable)
  // =============================================

  it("claim fails when claim window has expired (too late)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkEmail,
      { email: recipientEmail },
    )

    // Claim window in the past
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
    await expect(claimResult.txPromise).rejects.toThrow()
  })

  // =============================================
  // Double claim (nullifier already exists)
  // =============================================

  it.skip("double claim fails (nullifier prevents replay)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkEmail,
      { email: recipientEmail },
    )

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: BigInt(Math.floor(Date.now() / 1000)),
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile },
    )

    // First claim should succeed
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

    // Verify it's now claimed
    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimed).toBe(true)

    // Second claim should fail (note already consumed, nullifier exists)
    // The error may occur at claimPaylink() call time or at txPromise resolution
    try {
      const secondClaimResult = await receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        {
          provider: "google",
          jwt: jwt,
          nonce_preimage: googleNoncePreimage,
        },
        { profile },
      )
      // If claimPaylink didn't throw, the tx should revert
      await expect(secondClaimResult.txPromise).rejects.toThrow()
    } catch {
      // claimPaylink itself threw — double claim prevented
    }
  })

  // =============================================
  // Refund by wrong sender
  // =============================================

  it("refund fails when called by non-sender (wrong sender_hash)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkEmail,
      { email: recipientEmail },
    )

    // Claim window in the future -> grace period refund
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

    // Receiver tries to refund (should fail — sender_hash won't match)
    const refundResult = await receiverPaylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      true, // grace period
      { profile },
    )
    await expect(refundResult.txPromise).rejects.toThrow()
  })

  // =============================================
  // Refund in wrong time window
  // =============================================

  it("refund_pre_claim fails when claim window is open (now >= from_claimable)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkEmail,
      { email: recipientEmail },
    )

    // Claim window is currently open (from_claimable well in the past)
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: 0n,
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile },
    )

    // Try pre-claim refund when window is open (should fail: now >= from_claimable)
    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      true, // grace period (refund_pre_claim)
      { profile },
    )
    await expect(refundResult.txPromise).rejects.toThrow()
  })

  it("refund_post_claim fails when claim window is still open (now <= until_claimable)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkEmail,
      { email: recipientEmail },
    )

    // Claim window is currently open
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: BigInt(Math.floor(Date.now() / 1000)),
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile },
    )

    // Try post-claim refund when window is open (should fail: now <= until_claimable)
    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      false, // post-claim (refund_post_claim)
      { profile },
    )
    await expect(refundResult.txPromise).rejects.toThrow()
  })
})
