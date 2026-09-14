/**
 * PaylinkDirect deposit flows:
 *   - deposit -> claim (no proof needed)
 *   - deposit -> refund inside the refund window, then claim fails
 *   - deposit -> claim inside the overlap, then refund fails
 *   - refund fails with the refund window closed and the claim window open
 *   - deposit -> refund after expiry
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 *
 * Bootstraps via `setupOxideTokenSandbox` (L1 portal + TEE-signer
 * registration + L1→L2 deposit-claim funding). Aligns the sandbox's
 * relayer/holder indices with `SENDER_ACCOUNT_INDEX = 1` so the depositor
 * starts with funds.
 *
 * The token is passed as a runtime deposit arg via the `token` field of the
 * paylink init params.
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
import { setupOxideTokenSandbox } from "../../utils/oxideTokenSandbox"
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
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"
import { shouldProfile } from "../../utils/testFlags.js"
import { inspectTransaction } from "../../utils/txInspector.js"
import { createTransferEventSource } from "../../../src/services/transferEventSource.js"
import { expectRejects } from "../../utils/expectRejects.js"
import {
  writeBenchmarkReport,
  BenchmarkEntry,
  profileStepsFor,
} from "../../utils/benchmarkReporter.js"

const profile = shouldProfile()

const REFUND_MEMO = "rent, refunded"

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
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver

  beforeAll(async () => {
    // Align the sandbox's relayer/holder indices with `SENDER_ACCOUNT_INDEX`
    // so the depositor (sender) is funded and the token service has them as
    // the holder. Without this, the sandbox default (relayer=0, holder=2)
    // leaves index 1 unfunded.
    const sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: SENDER_ACCOUNT_INDEX,
      holderAccountIndex: SENDER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    wallet = sandbox.wallet
    contractService = sandbox.contractService
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata
    node = sandbox.node
    const tokenContract = sandbox.tokenContract
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken)
    tokenInstance = (await node.getContract(token)) as ContractInstanceWithAddress

    deployerAccount = sandbox.accounts[DEFAULT_ACCOUNT_INDEX]!
    senderAccount = sandbox.accounts[SENDER_ACCOUNT_INDEX]!
    recipientAccount = sandbox.accounts[RECEIVER_ACCOUNT_INDEX]!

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
    await receiverWallet.pxe.registerContractClass(tokenArtifact)
    await receiverWallet.pxe.registerContract(tokenInstance)
    await receiverWallet.setAccounts([recipientAccount])

    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      undefined,
      sandbox.teeSigner,
    )
  }, 600_000)

  afterAll(() => {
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

    const memo = "for the tickets ✓"
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        window: {
          fromClaimable: 0n,
          untilClaimable: BigInt((await getChainTimestamp(node)) + 86400),
          refundableUntil: 0n,
        },
        masterSecret: Fr.random(),
        memo,
        senderTag: "creator-tag",
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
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
      paylinkParams.taggingPublicKey,
    )
    expect(isClaimed).toBe(false)

    // The claimer reads the memo and the creator's tag off the escrow's funding Transfer event,
    // whose `from` is the creator.
    const deposit = await receiverPaylinkService.readDepositMeta(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams,
    )
    expect(deposit?.memo).toBe(memo)
    expect(deposit?.senderTag).toBe("creator-tag")
    expect(deposit?.from.toLowerCase()).toBe(senderAccount.getAddress().toString().toLowerCase())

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

    expect(await receiverTokenService.readBalanceAssumingSynced(recipientAccount)).toBe(
      balanceAfter,
    )
    expect(balanceAfter).toBeGreaterThan(balanceBefore)

    // The claim `Transfer` carries the memo in its meta, so a wallet rebuilt from chain events
    // alone (the scanner's restore path) still sees it.
    const claimTxHash = (await claimResult.txPromise).txHash.toString()
    const events = await createTransferEventSource({
      wallet: receiverWallet,
      tokenAddress: token.toString(),
      accountAddress: recipientAccount.getAddress().toString(),
    }).listIncoming(1, Number(await node.getBlockNumber()) + 1)
    const claimEvent = events.find((e) => e.txHash === claimTxHash)
    expect(claimEvent?.memo).toBe(memo)

    // Verify claimed
    const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams.initHash,
      paylinkParams.secret,
      paylinkParams.taggingPublicKey,
    )
    expect(isClaimedAfter).toBe(true)
  })

  // =============================================
  // deposit -> refund inside the refund window (claim window open too)
  // =============================================

  it("deposit -> refund in window while claimable, then claim reverts", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)

    // Refund window spans the whole claim window: both claim() and refund() are valid now.
    const until = BigInt((await getChainTimestamp(node)) + 86400)
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        window: {
          fromClaimable: 0n,
          untilClaimable: until,
          refundableUntil: until,
        },
        masterSecret: Fr.random(),
        memo: REFUND_MEMO,
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    benchmarkResults.push({
      flowName: "paylink-direct",
      functionName: "deposit (refund in window)",
      txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
      ...profileStepsFor(paylinkService, profile),
    })

    const balanceBefore = await tokenService.getBalance(senderAccount)

    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.taggingSecret!,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      { profile, memo: REFUND_MEMO },
    )
    await refundResult.txHash
    await refundResult.txPromise

    benchmarkResults.push({
      flowName: "paylink-direct",
      functionName: "refund (in window)",
      txInspection: await inspectTransaction(
        new TxHash(Fr.fromString((await refundResult.txPromise).txHash)),
        node,
      ),
      ...profileStepsFor(paylinkService, profile),
    })

    const balanceAfter = await tokenService.getBalance(senderAccount)

    expect(await tokenService.readBalanceAssumingSynced(senderAccount)).toBe(balanceAfter)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)

    // The refund `Transfer` returns the creator's memo in its meta.
    const refundTxHash = (await refundResult.txPromise).txHash.toString()
    const refundEvents = await createTransferEventSource({
      wallet,
      tokenAddress: token.toString(),
      accountAddress: senderAccount.getAddress().toString(),
    }).listIncoming(1, Number(await node.getBlockNumber()) + 1)
    expect(refundEvents.find((e) => e.txHash === refundTxHash)?.memo).toBe(REFUND_MEMO)
    // The refund spent the escrow's single nullifier; a claim now fails.
    await expectRejects(() =>
      receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkDirect,
        paylinkParams,
        {} as any,
        { profile },
      ),
    )
  })

  // =============================================
  // deposit -> claim inside the overlap, then the creator's refund fails
  // =============================================

  it("deposit -> claim while refundable, then refund fails", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)

    const until = BigInt((await getChainTimestamp(node)) + 86400)
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        window: { fromClaimable: 0n, untilClaimable: until, refundableUntil: until },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams,
      {} as any,
      { profile },
    )
    await claimResult.txHash
    await claimResult.txPromise

    // The claim spent the escrow's single nullifier; the still-open refund window cannot reopen it.
    await expectRejects(() =>
      paylinkService.refundPaylink(
        DEFAULT_CONTRACTS.paylinkDirect,
        paylinkParams.secret,
        paylinkParams.initHash,
        paylinkParams.taggingSecret!,
        new TxHash(Fr.fromString(paylinkParams.txHash)),
        { profile },
      ),
    )
  })

  // =============================================
  // deposit -> refund window closed, claim window still open: no refund branch is valid
  // =============================================

  it("refund fails once the refund window has closed but the link is still claimable", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        window: {
          fromClaimable: 0n,
          untilClaimable: BigInt((await getChainTimestamp(node)) + 86400),
          refundableUntil: 1n,
        },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expectRejects(() =>
      paylinkService.refundPaylink(
        DEFAULT_CONTRACTS.paylinkDirect,
        paylinkParams.secret,
        paylinkParams.initHash,
        paylinkParams.taggingSecret!,
        new TxHash(Fr.fromString(paylinkParams.txHash)),
        { profile },
      ),
    )
  })

  // =============================================
  // deposit -> refund after expiry (now > until_claimable)
  // =============================================

  it("deposit -> refund after the claim window expired", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)

    // Claim window already in the past; only the expired refund branch is valid.
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        window: {
          fromClaimable: 0n,
          untilClaimable: 1n,
          refundableUntil: 0n,
        },
        masterSecret: Fr.random(),
        memo: REFUND_MEMO,
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    benchmarkResults.push({
      flowName: "paylink-direct",
      functionName: "deposit (refund expired)",
      txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
      ...profileStepsFor(paylinkService, profile),
    })

    const balanceBefore = await tokenService.getBalance(senderAccount)

    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.taggingSecret!,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      { profile, memo: REFUND_MEMO },
    )
    await refundResult.txHash
    await refundResult.txPromise

    benchmarkResults.push({
      flowName: "paylink-direct",
      functionName: "refund (expired)",
      txInspection: await inspectTransaction(
        new TxHash(Fr.fromString((await refundResult.txPromise).txHash)),
        node,
      ),
      ...profileStepsFor(paylinkService, profile),
    })

    const balanceAfter = await tokenService.getBalance(senderAccount)

    expect(await tokenService.readBalanceAssumingSynced(senderAccount)).toBe(balanceAfter)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)

    // The refund `Transfer` returns the creator's memo in its meta.
    const refundTxHash = (await refundResult.txPromise).txHash.toString()
    const refundEvents = await createTransferEventSource({
      wallet,
      tokenAddress: token.toString(),
      accountAddress: senderAccount.getAddress().toString(),
    }).listIncoming(1, Number(await node.getBlockNumber()) + 1)
    expect(refundEvents.find((e) => e.txHash === refundTxHash)?.memo).toBe(REFUND_MEMO)
  })
})
