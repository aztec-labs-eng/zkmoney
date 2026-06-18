/**
 * PaylinkDirect deposit flows:
 *   - deposit -> claim (no proof needed)
 *   - deposit -> refund pre-claim (refund_pre_claim)
 *   - deposit -> refund post-claim (refund_post_claim)
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 *
 * Bootstraps via `setupAssertedTokenSandbox` (L1 portal + TEE-signer
 * registration + L1→L2 deposit-claim funding). Aligns the sandbox's
 * relayer/holder indices with `SENDER_ACCOUNT_INDEX = 1` so the depositor
 * starts with funds.
 *
 * Note: PaylinkDirect uses the shared paylink_note lib with hardcoded
 * TOKEN_ADDRESS. We patch the lib with the sandbox-deployed token address,
 * recompile, and use the fresh artifact.
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  waitForPaylinkDepositMined,
  getChainTimestamp,
} from "../../utils"
import { patchAndCompilePaylink } from "../../utils/patchPaylink"
import { setupAssertedTokenSandbox } from "../../utils/assertedTokenOxideSandbox"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { shouldProfile } from "../../utils/testFlags.js"
import { inspectTransaction } from "../../utils/txInspector.js"
import {
  writeBenchmarkReport,
  BenchmarkEntry,
  profileStepsFor,
} from "../../utils/benchmarkReporter.js"

const profile = shouldProfile()

describe("PaylinkDirect: deposit flows", () => {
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
  let receiverWallet: ObsidionWalletTest
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let restorePatch: (() => void) | undefined
  let resolveSpendMetadata: SpendMetadataResolver

  beforeAll(async () => {
    // Align the sandbox's relayer/holder indices with `SENDER_ACCOUNT_INDEX`
    // so the depositor (sender) is funded and the token service has them as
    // the holder. Without this, the sandbox default (relayer=0, holder=2)
    // leaves index 1 unfunded.
    const sandbox = await setupAssertedTokenSandbox({
      relayerAccountIndex: SENDER_ACCOUNT_INDEX,
      holderAccountIndex: SENDER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    wallet = sandbox.wallet
    contractService = sandbox.contractService
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    node = sandbox.node
    const tokenContract = sandbox.tokenContract
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
    tokenInstance = (await node.getContract(token)) as ContractInstanceWithAddress

    deployerAccount = sandbox.accounts[DEFAULT_ACCOUNT_INDEX]!
    senderAccount = sandbox.accounts[SENDER_ACCOUNT_INDEX]!
    recipientAccount = sandbox.accounts[RECEIVER_ACCOUNT_INDEX]!

    // Patch paylink_note lib with the deployed token address and compile
    // paylink_direct against it.
    restorePatch = await patchAndCompilePaylink("paylink_direct", {
      tokenAddress: token.toString(),
    })

    // Load fresh artifact from disk (bypasses vitest's cached static import)
    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkDirect, freshArtifact)

    await wallet.setAccounts([senderAccount])

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      undefined,
      undefined,
      sandbox.teeSigner,
    )

    // Set up receiver PXE
    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]!
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(
      receiverWallet,
      recipientAccount,
      token,
      sandbox.teeSigner,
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
      sandbox.teeSigner,
    )
  }, 600_000)

  afterAll(() => {
    if (restorePatch) restorePatch()
    if (benchmarkResults.length > 0) {
      writeBenchmarkReport(benchmarkResults, "paylink-direct-benchmark")
    }
  })

  // =============================================
  // deposit -> claim (no proof)
  // =============================================

  it("deposit -> claim (direct, no proof)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)
    expect(commitment).toBe(0n)

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        from_claimable: 0n,
        until_claimable: BigInt((await getChainTimestamp(node)) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    benchmarkResults.push({
      flowName: "paylink-direct",
      functionName: "deposit",
      txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
      ...profileStepsFor(paylinkService, profile),
    })

    // Verify not claimed
    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimed).toBe(false)

    // Claim — no proof needed
    const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams,
      {} as any, // DirectClaimInput — empty
      { profile },
    )
    await claimResult.txHash
    await claimResult.txPromise

    benchmarkResults.push({
      flowName: "paylink-direct",
      functionName: "claim",
      txInspection: await inspectTransaction(
        new TxHash(Fr.fromString((await claimResult.txPromise).txHash)),
        node,
      ),
      ...profileStepsFor(receiverPaylinkService, profile),
    })

    const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)

    // Verify claimed
    const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimedAfter).toBe(true)
  })

  it.skip("deposit -> claim with zeroed trailing ciphertext fields", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)
    expect(commitment).toBe(0n)

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        from_claimable: 0n,
        until_claimable: BigInt((await getChainTimestamp(node)) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    expect(paylinkParams.ciphertext.length).toBeGreaterThanOrEqual(3)
    // We can strip some of the ciphertext here that is no needed, so if we ever do an offchain message,
    // we do not need to broadcast is. Currently 5 fields is all we can strip.
    // still ~160 byte reduction of data to transmit.
    // On the receiver side, we will need to pad back to 15 fields as this is what the plumbing in
    // the pxe expects. But this is ezpz.
    const zeroTrailingPaylinkParams = {
      ...paylinkParams,
      ciphertext: paylinkParams.ciphertext.map((field, index, ciphertext) =>
        index >= ciphertext.length - 5 ? Fr.ZERO : field,
      ),
    }
    console.log("zeroTrailingPaylinkParams.ciphertext", zeroTrailingPaylinkParams.ciphertext)

    expect(zeroTrailingPaylinkParams.ciphertext).toHaveLength(paylinkParams.ciphertext.length)

    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkDirect,
      zeroTrailingPaylinkParams.initHash,
      zeroTrailingPaylinkParams.secret,
    )
    expect(isClaimed).toBe(false)

    const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      zeroTrailingPaylinkParams,
      {} as any,
      { profile },
    )
    await claimResult.txHash
    await claimResult.txPromise

    const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)

    const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkDirect,
      zeroTrailingPaylinkParams.initHash,
      zeroTrailingPaylinkParams.secret,
    )
    expect(isClaimedAfter).toBe(true)
  })

  // =============================================
  // deposit -> refund pre-claim (now < from_claimable)
  // =============================================

  it("deposit -> refund pre-claim (grace period)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)

    // Set claim window far in the future so we're in the grace period
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        from_claimable: BigInt((await getChainTimestamp(node)) + 86400),
        until_claimable: BigInt((await getChainTimestamp(node)) + 86500),
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    benchmarkResults.push({
      flowName: "paylink-direct",
      functionName: "deposit (refund_pre_claim)",
      txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
      ...profileStepsFor(paylinkService, profile),
    })

    const balanceBefore = await tokenService.getBalance(senderAccount)

    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      true,
      { profile },
    )
    await refundResult.txHash
    await refundResult.txPromise

    benchmarkResults.push({
      flowName: "paylink-direct",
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
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)

    // Set claim window in the past so it's already expired
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        from_claimable: 0n,
        until_claimable: 1n,
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    benchmarkResults.push({
      flowName: "paylink-direct",
      functionName: "deposit (refund_post_claim)",
      txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
      ...profileStepsFor(paylinkService, profile),
    })

    const balanceBefore = await tokenService.getBalance(senderAccount)

    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.ciphertext,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      false,
      { profile },
    )
    await refundResult.txHash
    await refundResult.txPromise

    benchmarkResults.push({
      flowName: "paylink-direct",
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
