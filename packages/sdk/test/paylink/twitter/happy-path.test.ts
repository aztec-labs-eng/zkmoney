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
  waitForPaylinkDepositMined,
} from "../../utils"
import { shouldProfile } from "../../utils/testFlags.js"
import { patchAndCompilePaylink } from "../../utils/patchPaylink"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { attestation2 } from "../../fixtures/twitter/twitterTLSFixture"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"
import { AttestationFile } from "../../../src/twitter/att_verifier_parsing/src"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { parseUnits } from "viem"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { LocalTeeSigner } from "@oxide/tee/signer.js"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import {
  initializePortalAndRegisterTeeForAssertedToken,
  l1DepositAndClaimPrivateBalance,
  tryDeploySandboxTeePortalStack,
  type SandboxTeePortalStack,
} from "../../utils/assertedTokenOxideSandbox"

const profile = shouldProfile()

describe("PaylinkTwitter: happy path", () => {
  let wallet: ObsidionWalletTest
  let senderAccount: BaseAccount
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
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
  let teeSigner: LocalTeeSigner
  let oxideStack: SandboxTeePortalStack | null
  let resolveSpendMetadata: SpendMetadataResolver

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
    } = await setupTest()

    wallet = _wallet
    senderAccount = _accounts[SENDER_ACCOUNT_INDEX]
    recipientAccount = _accounts[RECEIVER_ACCOUNT_INDEX]
    contractService = _contractService
    sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod
    node = _wallet.node

    // ─── AssertedToken oxide-stack bootstrap (mirrors email/direct tests) ───
    const rollupVersion = BigInt((await wallet.node.getNodeInfo()).rollupVersion)
    teeSigner = await LocalTeeSigner.random({
      l1Portal: TeeEthAddress.ZERO,
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      l2Bridge: AztecAddress.ZERO,
      rollupVersion,
    })

    oxideStack = await tryDeploySandboxTeePortalStack(wallet.node, teeSigner)
    if (!oxideStack) {
      throw new Error(
        "Paylink-twitter test requires Anvil on L1 (same host as `aztec start --local-network`). " +
          "Could not reach L1 RPC — need TEEPortal deploy + registerTeeSigner + L1 deposit → L2 claim funding.",
      )
    }

    const accountsData = await getInitialTestAccountsData()
    resolveSpendMetadata = async (nullified) => {
      const accountData = accountsData.find((account) => account.address.equals(nullified.owner))
      if (!accountData) {
        throw new Error(`No test account data for nullified note owner ${nullified.owner}`)
      }
      return buildSpendMetadata({
        secret: accountData.secret,
        salt: accountData.salt,
        signingKey: accountData.signingKey,
        creationTxHash: nullified.creationTxHash,
      })
    }

    tokenService = await TokenService.create(wallet, senderAccount, "USDC", undefined, teeSigner)
    const portalEth = EthAddress.fromString(oxideStack.l1Deployment.tokenPortal)
    const tokenContract = await tokenService.deployToken(
      portalEth,
      "USD Coin",
      "USDC",
      9,
      senderAccount.getAddress(),
      senderAccount.getAddress(),
      { deployerAccount: senderAccount },
    )
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
    tokenInstance = (await node.getContract(token)!) as ContractInstanceWithAddress

    teeSigner = teeSigner.withBridgeContext({
      l1Portal: TeeEthAddress.fromString(oxideStack.l1Deployment.tokenPortal),
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      l2Bridge: tokenContract.address,
      rollupVersion,
    })
    tokenService.setTeeSigner(teeSigner)

    await contractService.setContractAddress(DEFAULT_CONTRACTS.assertedToken, tokenContract.address)

    const bridgeArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.assertedToken,
    )
    await initializePortalAndRegisterTeeForAssertedToken({
      teeSigner,
      oxideStack,
      l2BridgeAddress: tokenContract.address,
      wallet,
      relayerAccount: senderAccount,
      feePaymentMethod: sponsoredFeePaymentMethod,
      bridgeArtifact,
    })

    // Fund the sender — L1 deposit → L2 claim, replaces the legacy dripToken faucet.
    const senderBridgeSharedSecret = Fr.random()
    await l1DepositAndClaimPrivateBalance({
      oxideStack,
      wallet,
      feePaymentMethod: sponsoredFeePaymentMethod,
      claimSender: senderAccount,
      recipient: senderAccount.getAddress(),
      amount: parseUnits("1000", 9),
      sharedSecretFr: senderBridgeSharedSecret,
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      teeSigner,
      tokenContract,
    })

    // Patch TOKEN_ADDRESS and compile PaylinkTwitter
    restorePatch = await patchAndCompilePaylink("paylink_twitter", {
      tokenAddress: token.toString(),
    })

    // Load fresh artifact
    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_twitter/paylink_twitter-PaylinkTwitter.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkTwitter, freshArtifact)

    await wallet.setAccounts([senderAccount])

    paylinkService = new PaylinkService(wallet, senderAccount, tokenService, contractService)

    // Receiver PXE
    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(
      receiverWallet,
      recipientAccount,
      "USDC",
      undefined,
      teeSigner,
    )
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
    )
  }, 600_000)

  afterAll(() => {
    if (restorePatch) restorePatch()
  })

  // =============================================
  // deposit -> claim
  // =============================================

  it("deposit -> claim (Twitter zkTLS attestation)", async () => {
    commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkTwitter, {
      username: "niallinio",
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        from_claimable: 0n,
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkTwitter,
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    // Verify not claimed
    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkTwitter,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimed).toBe(false)

    // Claim
    const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

    const attestationData: AttestationFile = JSON.parse(JSON.stringify(attestation2))
    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkTwitter,
      paylinkParams,
      attestationData,
      { profile },
    )
    await claimResult.txHash
    await claimResult.txPromise

    const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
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
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    const balanceBefore = await tokenService.getBalance(senderAccount)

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

    const balanceAfter = await tokenService.getBalance(senderAccount)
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
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    const balanceBefore = await tokenService.getBalance(senderAccount)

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

    const balanceAfter = await tokenService.getBalance(senderAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  })
})
