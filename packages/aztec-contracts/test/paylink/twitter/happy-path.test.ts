/**
 * PaylinkTwitter happy-path:
 *   - deposit -> claim (Twitter zkTLS attestation)
 *   - deposit -> refund pre-claim (grace period)
 *   - deposit -> refund post-claim (claim window expired)
 *   - isPaylinkClaimed check
 *
 * Prerequisites: aztec start (sandbox only)
 *
 * Note: PaylinkTwitter uses hardcoded TOKEN_ADDRESS from paylink_note lib.
 * We must deploy a token, patch lib.nr with the real address, and recompile.
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  setupTest,
} from "../../utils"
import { shouldProfile } from "../../utils/testFlags.js"
import { patchAndCompilePaylink } from "../../utils/patchPaylink"
import { createMockAttestedLedger } from "../../utils/mockAttestedLedger.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ContractService, DEFAULT_CONTRACTS, TokenService, TokenBridgeService } from "../../../src"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { attestation2 } from "./twitterTLSFixture"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"
import { AttestationFile } from "../../../src/twitter/att_verifier_parsing/src"
import { Contract } from "@aztec/aztec.js/contracts"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"

const profile = shouldProfile()

describe("PaylinkTwitter: happy path", () => {
  let wallet: ObsidionWalletTest
  let senderAccount: BaseAccount
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let token: AztecAddress
  let tokenService: TokenService
  let node: AztecNode
  let paylinkService: PaylinkService
  let receiverWallet: ObsidionWalletTest
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let commitment: FieldLike
  let restorePatch: (() => void) | undefined

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
    } = await setupTest()

    wallet = _wallet
    senderAccount = _accounts[SENDER_ACCOUNT_INDEX]
    recipientAccount = _accounts[RECEIVER_ACCOUNT_INDEX]
    contractService = _contractService
    node = _wallet.node

    tokenService = await TokenService.create(wallet, senderAccount, "USDC", createMockAttestedLedger())
    const bridgeService = await TokenBridgeService.create(wallet, senderAccount, tokenService)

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

    // Patch TOKEN_ADDRESS and compile PaylinkTwitter
    restorePatch = patchAndCompilePaylink("paylink_twitter", {
      tokenAddress: token.toString(),
    })

    // Load fresh artifact
    const artifactJsonPath = resolve(
      __dirname,
      "../../../src/artifacts/target/paylink_twitter/paylink_twitter-PaylinkTwitter.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkTwitter, freshArtifact)

    await wallet.setAccounts([senderAccount])

    const mockLedger = createMockAttestedLedger()

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      undefined,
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
    await receiverWallet.setAccounts([recipientAccount])

    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      undefined,
      undefined as any,
      mockLedger,
    )

    // Mint tokens for the sender via bridge drip
    const dripTx = await bridgeService.dripToken("1000", {
      userAccount: senderAccount,
    })
    await dripTx.txPromise
  }, 600_000)

  afterAll(() => {
    if (restorePatch) restorePatch()
  })

  // =============================================
  // deposit -> claim
  // =============================================

  it("deposit -> claim (Twitter zkTLS attestation)", async () => {
    commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkTwitter,
      { username: "niallinio" },
    )

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        from_claimable: 0n,
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkTwitter,
      { profile },
    )

    // Verify not claimed
    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkTwitter,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimed).toBe(false)

    // Claim
    const balanceBefore = await receiverTokenService.getPrivateBalance(recipientAccount)

    const attestationData: AttestationFile = JSON.parse(JSON.stringify(attestation2))
    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkTwitter,
      paylinkParams,
      attestationData,
      { profile },
    )
    await claimResult.txHash
    await claimResult.txPromise

    const balanceAfter = await receiverTokenService.getPrivateBalance(recipientAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)

    // Verify claimed
    const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkTwitter,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimedAfter).toBe(true)
  })

  // =============================================
  // deposit -> refund pre-claim (grace period)
  // =============================================

  it("deposit -> refund pre-claim (grace period)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkTwitter,
      { username: "niallinio" },
    )

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        from_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86500),
      },
      DEFAULT_CONTRACTS.paylinkTwitter,
      { profile },
    )

    const balanceBefore = await tokenService.getPrivateBalance(senderAccount)

    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkTwitter,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      true,
      { profile },
    )
    await refundResult.txHash
    await refundResult.txPromise

    const balanceAfter = await tokenService.getPrivateBalance(senderAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  })

  // =============================================
  // deposit -> refund post-claim (claim window expired)
  // =============================================

  it("deposit -> refund post-claim (claim window expired)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkTwitter,
      { username: "niallinio" },
    )

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        from_claimable: 0n,
        until_claimable: 1n,
      },
      DEFAULT_CONTRACTS.paylinkTwitter,
      { profile },
    )

    const balanceBefore = await tokenService.getPrivateBalance(senderAccount)

    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkTwitter,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      false,
      { profile },
    )
    await refundResult.txHash
    await refundResult.txPromise

    const balanceAfter = await tokenService.getPrivateBalance(senderAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  })
})
