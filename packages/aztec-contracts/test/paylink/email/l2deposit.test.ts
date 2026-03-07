/**
 * PaylinkEmail L2 deposit flows:
 *   - L2 deposit -> L2 claim (claim_l2)
 *   - L2 deposit -> L1 claim (claim_l1 via bridge exit)
 *   - L2 deposit -> L2 refund pre-claim (refund_pre_claim_l2)
 *   - L2 deposit -> L2 refund post-claim (refund_post_claim_l2)
 *   - L2 deposit -> L1 refund post-claim (refund_post_claim_l1) — cross-layer refund
 *
 * Prerequisites: aztec start (sandbox only)
 *
 * Note: PaylinkEmail has hardcoded TOKEN_ADDRESS and TOKEN_BRIDGE_ADDRESS.
 * We must deploy a token, patch the contract source with real addresses,
 * recompile, and use the fresh artifact. The bridge address uses a dummy
 * non-zero address for L2-only tests where bridge functions aren't exercised.
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  setupTest,
  PAYLINK_SERVICE_URL,
  MINT_AMOUNT,
  restoreFetch,
  createJwtPayload,
  setupJwtMocking,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  APPLE_AUD,
} from "../../utils"
import { patchAndCompilePaylinkEmail } from "../../utils/patchPaylinkEmail"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ContractService, DEFAULT_CONTRACTS, TokenService, Visibility } from "../../../src"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { EmailRegistryService } from "../../../src/services/EmailRegistryService"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { Contract, ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { generateAppleSignInFixture } from "../../utils/appleJwtGenerator"
import { computeNonce } from "../../../src/email"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { shouldProfile } from "../../utils/testFlags.js"

const profile = shouldProfile()

describe("PaylinkEmail: L2 deposit flows", () => {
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
  let jwt: string
  let generatedAppleFixture: ReturnType<typeof generateAppleSignInFixture>
  let googleNoncePreimage: bigint
  let appleNoncePreimage: bigint
  let restorePatch: (() => void) | undefined
  // Bridge address (needed for L1 claim test + hardcoded in compiled artifact)
  let bridgeAddress: AztecAddress
  let bridgeArtifact: ContractArtifact
  let bridgeInstance: ContractInstanceWithAddress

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

    tokenService = await TokenService.create(wallet, senderAccount)

    const tokenContract = await tokenService.deployToken("USDC", "USDC", 9, {
      minter: senderAccount.getAddress(),
      deployerAccount: senderAccount,
    })
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract("USDC")
    tokenInstance = (await node.getContract(token)!) as ContractInstanceWithAddress

    // Deploy bridge contract (needed for L1 claim test + hardcoded in compiled artifact)
    bridgeArtifact = await contractService.getArtifactForContract("obsidionTokenBridge")
    const bridge = await Contract.deploy(wallet, bridgeArtifact, [
      deployerAccount.getAddress(),
      EthAddress.random(),
      new Fr(31337n),
    ]).send(await wallet.getDefaultSendOptions(deployerAccount.getAddress()))
    bridgeAddress = bridge.address
    bridgeInstance = (await node.getContract(bridgeAddress)!) as ContractInstanceWithAddress

    // Set token on bridge (needed for L1 claim which calls bridge.exit_to_l1_private)
    const bridgeContract = Contract.at(bridgeAddress, bridgeArtifact, wallet)
    await bridgeContract.methods
      .set_token(token)
      .send(await wallet.getDefaultSendOptions(deployerAccount.getAddress()))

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
    await emailRegistryService.addAudToContract()

    // Patch PaylinkEmail with actual token + bridge + registry addresses and recompile
    restorePatch = patchAndCompilePaylinkEmail({
      tokenBridgeAddress: bridgeAddress.toString(),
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

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
      undefined as any,
    )

    // Set up receiver PXE
    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(receiverWallet, recipientAccount)
    await receiverWallet.pxe.registerContract({
      instance: tokenInstance,
      artifact: tokenArtifact,
    })
    await receiverWallet.pxe.registerContract({
      instance: bridgeInstance,
      artifact: bridgeArtifact,
    })
    await receiverWallet.setAccounts([recipientAccount])

    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      emailRegistryAddress,
    )

    // Mint tokens for the sender
    const mint = await tokenService.mintToken(
      senderAccount.getAddress(),
      MINT_AMOUNT.toString(),
      Visibility.PRIVATE,
      { userAccount: senderAccount, useRawAmount: true },
    )
    await mint.txPromise
  }, 600_000)

  afterAll(() => {
    restoreFetch()
    if (restorePatch) restorePatch()
  })

  // =============================================
  // L2 deposit -> L2 claim
  // =============================================

  it("L2 deposit -> L2 claim (Google JWT)", async () => {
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

    // Verify not claimed
    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimed).toBe(false)

    // Claim via L2
    const balanceBefore = await receiverTokenService.getPrivateBalance(recipientAccount)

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

    const balanceAfter = await receiverTokenService.getPrivateBalance(recipientAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)

    // Verify claimed after claim
    const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimedAfter).toBe(true)
  })

  it("L2 deposit -> L2 claim (Apple JWT)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkEmail,
      { email: "test@apple.com" },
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

    const balanceBefore = await receiverTokenService.getPrivateBalance(recipientAccount)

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

    const balanceAfter = await receiverTokenService.getPrivateBalance(recipientAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  })

  // =============================================
  // L2 deposit -> L1 claim
  // =============================================

  it("L2 deposit -> L1 claim (claim_l1 exits to bridge)", async () => {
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

    const l1Recipient = EthAddress.random()

    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams,
      {
        provider: "google",
        jwt: jwt,
        nonce_preimage: googleNoncePreimage,
      },
      {
        profile,
        bridgeParams: {
          tokenBridgeAddress: bridgeAddress,
          l1ChainId: 31337n,
          l1Recipient,
          portal: EthAddress.random(),
        },
      },
    )
    await claimResult.txHash
    await claimResult.txPromise

    expect(claimResult).toBeDefined()
  })

  // =============================================
  // L2 deposit -> L2 refund (pre-claim: now < from_claimable)
  // =============================================

  it("L2 deposit -> L2 refund pre-claim (grace period)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkEmail,
      { email: recipientEmail },
    )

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

    const balanceBefore = await tokenService.getPrivateBalance(senderAccount)

    // Refund during grace period (gracePeriod = true -> refund_pre_claim_l2)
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

    const balanceAfter = await tokenService.getPrivateBalance(senderAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  })

  // =============================================
  // L2 deposit -> L2 refund (post-claim: now > until_claimable)
  // =============================================

  it("L2 deposit -> L2 refund post-claim (claim window expired)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkEmail,
      { email: recipientEmail },
    )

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

    const balanceBefore = await tokenService.getPrivateBalance(senderAccount)

    // Refund after claim window expired (gracePeriod = false -> refund_post_claim_l2)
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

    const balanceAfter = await tokenService.getPrivateBalance(senderAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  })

  // =============================================
  // L2 deposit -> L1 refund (cross-layer: refund_post_claim_l1)
  // =============================================

  it("L2 deposit -> L1 refund post-claim (refund_post_claim_l1 exits to bridge)", async () => {
    // For L1 refund, the sender_hash is Poseidon2::hash([l1_recipient.to_field()], 1)
    // But deposit_l2 computes sender_hash from msg_sender, not l1_recipient.
    // So refund_post_claim_l1 checks: Poseidon2::hash([l1_recipient], 1) == note.sender_hash
    // This means for L2 deposit -> L1 refund to work, we'd need:
    //   sender_hash == Poseidon2::hash([l1_recipient.to_field()], 1)
    // But deposit_l2 sets sender_hash = Poseidon2::hash([msg_sender.to_field()], 1)
    // So this flow is only valid when the sender's address == l1_recipient,
    // which is never true (AztecAddress vs EthAddress).
    //
    // This means L2 deposit -> L1 refund is NOT a valid flow by design.
    // The test below verifies this correctly fails.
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
        from_claimable: 0n,
        until_claimable: 1n,
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile },
    )

    // Reconstruct the paylink contract for direct method call
    const contractInstance =
      await paylinkService.reconstructPaylinkContractAndConsumeNote(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.secret,
        paylinkParams.initHash,
        paylinkParams.ciphertext,
        new TxHash(Fr.fromString(paylinkParams.txHash)),
      )

    // L1 refund should fail — sender_hash from deposit_l2 won't match any L1 address
    await expect(
      contractInstance.methods
        .refund_post_claim_l1!(EthAddress.random())
        .send(await wallet.getDefaultSendOptions(senderAccount.getAddress())),
    ).rejects.toThrow()
  })
})
