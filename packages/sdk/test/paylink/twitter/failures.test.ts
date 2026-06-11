/**
 * PaylinkTwitter failure cases:
 *   - Wrong attestation hash on claim
 *   - Claim outside window (too early)
 *   - Refund by wrong sender
 *   - Refund in wrong time window (pre-claim when open, post-claim when open)
 *
 * Prerequisites: aztec start (sandbox only)
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import {
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  waitForPaylinkDepositMined,
  getChainTimestamp,
} from "../../utils"
import { setupAssertedTokenSandbox } from "../../utils/assertedTokenOxideSandbox"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { shouldProfile } from "../../utils/testFlags.js"
import { patchAndCompilePaylink } from "../../utils/patchPaylink"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { attestation2 } from "./twitterTLSFixture"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { AttestationFile } from "../../../src/twitter/att_verifier_parsing/src"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"

const profile = shouldProfile()

describe("PaylinkTwitter: failure cases", () => {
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
  let restorePatch: (() => void) | undefined
  let resolveSpendMetadata: SpendMetadataResolver
  let teeSigner: Awaited<ReturnType<typeof setupAssertedTokenSandbox>>["teeSigner"]

  beforeAll(async () => {
    const sandbox = await setupAssertedTokenSandbox({
      relayerAccountIndex: SENDER_ACCOUNT_INDEX,
      holderAccountIndex: SENDER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    wallet = sandbox.wallet
    contractService = sandbox.contractService
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    teeSigner = sandbox.teeSigner
    node = sandbox.node
    senderAccount = sandbox.accounts[SENDER_ACCOUNT_INDEX]!
    recipientAccount = sandbox.accounts[RECEIVER_ACCOUNT_INDEX]!

    const tokenContract = sandbox.tokenContract
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
    tokenInstance = (await node.getContract(token)) as ContractInstanceWithAddress


    restorePatch = await patchAndCompilePaylink("paylink_twitter", {
      tokenAddress: token.toString(),
    })

    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_twitter/paylink_twitter-PaylinkTwitter.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkTwitter, freshArtifact)

    await wallet.setAccounts([senderAccount])

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      undefined,
      undefined,
      teeSigner,
    )

    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(
      receiverWallet,
      recipientAccount,
      "assertedToken",
      token,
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
      undefined,
      undefined,
      teeSigner,
    )

  }, 600_000)

  afterAll(() => {
    if (restorePatch) restorePatch()
  })

  // =============================================
  // Claim too early (before from_claimable)
  // =============================================

  it("claim fails when claim window hasn't opened (too early)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkTwitter,
      { username: "niallinio" },
    )

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        from_claimable: BigInt((await getChainTimestamp(node)) + 86400),
        until_claimable: BigInt((await getChainTimestamp(node)) + 172800),
      },
      DEFAULT_CONTRACTS.paylinkTwitter,
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    const attestationData: AttestationFile = JSON.parse(JSON.stringify(attestation2))
    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkTwitter,
      paylinkParams,
      attestationData,
      { profile },
    )
    await expect(claimResult.txPromise).rejects.toThrow()
  })

  // =============================================
  // Refund by wrong sender
  // =============================================

  it("refund fails when called by non-sender (wrong sender_hash)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkTwitter,
      { username: "niallinio" },
    )

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        from_claimable: BigInt((await getChainTimestamp(node)) + 86400),
        until_claimable: BigInt((await getChainTimestamp(node)) + 86500),
      },
      DEFAULT_CONTRACTS.paylinkTwitter,
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    // Receiver tries to refund (should fail — sender_hash won't match)
    const refundResult = await receiverPaylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkTwitter,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      true,
      { profile },
    )
    await expect(refundResult.txPromise).rejects.toThrow()
  })

  // =============================================
  // Refund in wrong time window
  // =============================================

  it("refund_pre_claim fails when claim window is open (now >= from_claimable)", async () => {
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
        until_claimable: BigInt((await getChainTimestamp(node)) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkTwitter,
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkTwitter,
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
      DEFAULT_CONTRACTS.paylinkTwitter,
      { username: "niallinio" },
    )

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        from_claimable: BigInt((await getChainTimestamp(node))),
        until_claimable: BigInt((await getChainTimestamp(node)) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkTwitter,
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkTwitter,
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
