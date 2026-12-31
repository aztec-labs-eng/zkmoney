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
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  waitForPaylinkDepositMined,
  getChainTimestamp,
} from "../../utils/index.js"
import { setupOxideTokenSandbox } from "../../utils/oxide/oxideTokenSandbox.js"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { type ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src/index.js"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { PaylinkService } from "../../../src/services/paylink/PaylinkService.js"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { ContractInstanceWithAddress } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"
import { shouldProfile } from "../../utils/bench/testFlags.js"
import { inspectTransaction } from "../../utils/bench/txInspector.js"
import { createTransferEventSource } from "../../../src/services/token/transferEventSource.js"
import { expectRejects } from "../../utils/expectRejects.js"
import {
  writeBenchmarkReport,
  type BenchmarkEntry,
  profileStepsFor,
} from "../../utils/bench/benchmarkReporter.js"

const profile = shouldProfile()

const REFUND_MEMO = "rent, refunded"

describe("PaylinkDirect: deposit flows", () => {
  const benchmarkResults: BenchmarkEntry[] = []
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
      sandbox.teeSigner,
    )

    // Set up receiver PXE
    const receiverSetup = await setupAdditionalPXE(wallet)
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

  it("a claimer resolves a link as soon as its deposit is mined, a block past its anchor", async () => {
    await receiverWallet.pxe.sync()
    const memo = "lunch"
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: 0n,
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

    const resolved = await receiverPaylinkService.resolveLink(paylinkParams)
    expect(resolved.note.amount).toBe(1000000n)
    expect(resolved.memo).toBe(memo)
  })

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
    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(paylinkParams)
    expect(isClaimed).toBe(false)

    // The claimer reads the memo and the creator's tag off the escrow's funding Transfer event,
    // whose `from` is the creator. The claimer's PXE moves to the block the deposit landed in.
    await receiverWallet.advance()
    const deposit = await receiverPaylinkService.readDepositMeta(paylinkParams)
    expect(deposit?.memo).toBe(memo)
    expect(deposit?.senderTag).toBe("creator-tag")
    expect(deposit?.from.toLowerCase()).toBe(senderAccount.getAddress().toString().toLowerCase())

    // Claim — no proof needed
    const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams,
      {},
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

    const { value: balanceAfter } = await receiverWallet.atAnchor(
      () => receiverTokenService.getBalance(recipientAccount),
      { fresh: true },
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
    const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(paylinkParams)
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

    // The deposit was awaited on the node, so the wallet's PXE may not hold its block yet.
    const { value: balanceBefore } = await wallet.atAnchor(
      () => tokenService.getBalance(senderAccount),
      { fresh: true },
    )

    const refundResult = await paylinkService.refundPaylink(paylinkParams, {
      profile,
      memo: REFUND_MEMO,
    })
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

    const { value: balanceAfter } = await wallet.atAnchor(
      () => tokenService.getBalance(senderAccount),
      { fresh: true },
    )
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
        {},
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
      {},
      { profile },
    )
    await claimResult.txHash
    await claimResult.txPromise

    // The claim spent the escrow's single nullifier; the still-open refund window cannot reopen it.
    await expectRejects(() => paylinkService.refundPaylink(paylinkParams, { profile }))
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

    await expectRejects(() => paylinkService.refundPaylink(paylinkParams, { profile }))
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

    // The deposit was awaited on the node, so the wallet's PXE may not hold its block yet.
    const { value: balanceBefore } = await wallet.atAnchor(
      () => tokenService.getBalance(senderAccount),
      { fresh: true },
    )

    const refundResult = await paylinkService.refundPaylink(paylinkParams, {
      profile,
      memo: REFUND_MEMO,
    })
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

    const { value: balanceAfter } = await wallet.atAnchor(
      () => tokenService.getBalance(senderAccount),
      { fresh: true },
    )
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
