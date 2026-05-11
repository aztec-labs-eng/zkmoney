/**
 * PaylinkEmail FPC benchmark: measures deposit, claim, and refund costs
 * when using the real ObsidionFPC contract with three entrypoints:
 *   - benchmark (no-auth baseline, setup-only)
 *   - benchmark_teardown (no-auth baseline with teardown phase)
 *   - sponsor_zk (ZK cert chain proof + Schnorr signature)
 *
 * Prerequisites: aztec start --sandbox + anvil
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  setupTest,
  restoreFetch,
  GOOGLE_CLIENT_ID,
  APPLE_AUD,
  setupObsidionFPC,
  registerObsidionFPCOnPXE,
  computeTpkMHash,
  buildZkPaymentMethod,
  ObsidionFPCFixture,
  getChainTimestamp,
  waitForPaylinkDepositMined,
} from "../../utils"
import { patchAndCompilePaylinkEmailZk } from "../../utils/patchPaylinkEmailZk"
import {
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
  type ZkJwtFixture,
} from "../../utils/zkJwtFixtureHelpers"
import { ensureZkJwtFixtureForCaller } from "../../utils/generateZkJwtFixture"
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
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { GasSettings } from "@aztec/stdlib/gas"
import { BenchmarkFeePaymentMethod } from "../../../src/feePaymentMethod/benchmark_fee_payment_method.js"
import { BenchmarkTeardownFeePaymentMethod } from "../benchmark_teardown_fee_payment_method.js"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"

const profile = shouldProfile()

// ── Test suite ──

describe("PaylinkEmail: FPC benchmark (ObsidionFPC)", () => {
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
  let restorePatch: (() => void) | undefined
  let fixture: ZkJwtFixture
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let receiverSponsoredFeePaymentMethod: SponsoredFeePaymentMethod

  // ObsidionFPC fixture (populated in beforeAll)
  let fpcFixture: ObsidionFPCFixture
  let fpcAddress: AztecAddress

  // tpkMHash per account (sender + receiver)
  let senderTpkMHash: Fr
  let receiverTpkMHash: Fr

  // Incrementing txIndex counter to avoid nullifier collisions
  const txIndexRef = { value: 0 }

  const recipientEmail = "johnny@obsidion.xyz"

  beforeAll(async () => {
    // ── 1. Standard sandbox setup ──
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _fpm,
    } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
    // Match happy-path-zk.test.ts index mapping: fixture caller is bound to
    // accounts[SENDER_ACCOUNT_INDEX], so that account is the claim recipient.
    senderAccount = _accounts[RECEIVER_ACCOUNT_INDEX]
    recipientAccount = _accounts[SENDER_ACCOUNT_INDEX]
    contractService = _contractService
    node = _wallet.node
    sponsoredFeePaymentMethod = _fpm

    // Bind the fixture to this recipient; regenerates if the on-disk one is stale.
    fixture = await ensureZkJwtFixtureForCaller(recipientAccount.getAddress().toString())

    // ── 2. Deploy + fund ObsidionFPC ──
    fpcFixture = await setupObsidionFPC(wallet, deployerAccount, sponsoredFeePaymentMethod)
    fpcAddress = fpcFixture.fpcAddress

    // Compute tpkMHash for sender (the account role that pays FPC fees on deposit).
    const accountsData = await getInitialTestAccountsData()
    senderTpkMHash = await computeTpkMHash(accountsData[RECEIVER_ACCOUNT_INDEX].secret)

    // ── 3. Deploy token, email registry, patch+compile paylink ──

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

    // Deploy email registry via server (same pattern as happy-path.test.ts)
    const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
    const emailRegistryServer = new EmailRegistryServer(
      // @ts-ignore
      wallet,
      deployerAccount,
      networkID.toString(),
      contractService,
    )
    const emailRegistryContract =
      await emailRegistryServer.deployEmailRegistryAndInitialize(GOOGLE_CLIENT_ID)
    emailRegistryAddress = emailRegistryContract.address
    emailRegistryArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.emailRegistry,
    )
    emailRegistryInstance = (await node.getContract(
      emailRegistryAddress,
    )!) as ContractInstanceWithAddress
    await emailRegistryServer.addAudToContract(APPLE_AUD)

    await registerFixtureRegistryEntries({
      emailRegistryServer,
      contractService,
      wallet,
      emailRegistryAddress,
      emailRegistryArtifact,
      deployerAccount,
      fixture,
    })

    // Patch PaylinkEmail (zkJWT variant) with actual token + registry addresses and recompile.
    restorePatch = await patchAndCompilePaylinkEmailZk({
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

    // ── 4. Setup receiver PXE ──
    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[SENDER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet
    receiverSponsoredFeePaymentMethod = receiverSetup.sponsoredFeePaymentMethod

    // Compute tpkMHash for receiver (the account role that claims and pays FPC fees).
    receiverTpkMHash = await computeTpkMHash(accountsData[SENDER_ACCOUNT_INDEX].secret)

    receiverTokenService = await TokenService.create(receiverWallet, recipientAccount, "USDC")

    // Register ObsidionFPC on receiver PXE
    await registerObsidionFPCOnPXE(receiverWallet, fpcFixture)

    // Register token + email registry on receiver PXE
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
      writeBenchmarkReport(benchmarkResults, "paylink-email-fpc-benchmark")
    }
  })

  // =============================================
  // Helper: build gas settings from node
  // =============================================

  async function getGasSettings(): Promise<GasSettings> {
    const minFees = await node.getCurrentMinFees()
    return GasSettings.fallback({ maxFeesPerGas: minFees })
  }

  // =============================================
  // benchmark flow (BenchmarkFeePaymentMethod)
  // =============================================

  describe("benchmark flow", () => {
    it("deposit -> claim (Google JWT) with benchmark FPC", async () => {
      const gasSettings = await getGasSettings()
      const maxFee = gasSettings.getFeeLimit().toBigInt()
      const senderPaymentMethod = new BenchmarkFeePaymentMethod(fpcAddress, gasSettings, maxFee)
      const receiverPaymentMethod = new BenchmarkFeePaymentMethod(fpcAddress, gasSettings, maxFee)

      const feeOptions = {
        sendOptions: {
          from: senderAccount.getAddress(),
          fee: { paymentMethod: senderPaymentMethod },
        },
        profile,
      }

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
          until_claimable: BigInt((await getChainTimestamp(node)) + 86400),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        feeOptions,
      )

      await waitForPaylinkDepositMined(node, paylinkParams)

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-fpc",
        functionName: "deposit (google)",
        txInspection: await inspectTransaction(
          new TxHash(Fr.fromString(paylinkParams.txHash)),
          node,
        ),
        ...profileStepsFor(paylinkService, profile),
      })

      // Verify not claimed
      const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.initHash,
        paylinkParams.secret,
      )
      expect(isClaimed).toBe(false)

      // Claim via L2 with benchmark FPC
      const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

      const receiverFeeOptions = {
        sendOptions: {
          from: recipientAccount.getAddress(),
          fee: { paymentMethod: receiverPaymentMethod },
        },
        profile,
      }

      const claimResult = await receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        toZkProofClaimInput(fixture),
        receiverFeeOptions,
      )
      await claimResult.txHash
      await claimResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-fpc",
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

    it("deposit -> refund pre-claim with benchmark FPC", async () => {
      const gasSettings = await getGasSettings()
      const maxFee = gasSettings.getFeeLimit().toBigInt()
      const senderPaymentMethod = new BenchmarkFeePaymentMethod(fpcAddress, gasSettings, maxFee)

      const feeOptions = {
        sendOptions: {
          from: senderAccount.getAddress(),
          fee: { paymentMethod: senderPaymentMethod },
        },
        profile,
      }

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
          from_claimable: BigInt((await getChainTimestamp(node)) + 86400),
          until_claimable: BigInt((await getChainTimestamp(node)) + 86500),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        feeOptions,
      )

      await waitForPaylinkDepositMined(node, paylinkParams)

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-fpc",
        functionName: "deposit (refund_pre_claim)",
        txInspection: await inspectTransaction(
          new TxHash(Fr.fromString(paylinkParams.txHash)),
          node,
        ),
        ...profileStepsFor(paylinkService, profile),
      })

      const balanceBefore = await tokenService.getBalance(senderAccount)

      // Refund during grace period (gracePeriod = true -> refund_pre_claim)
      const refundPaymentMethod = new BenchmarkFeePaymentMethod(fpcAddress, gasSettings, maxFee)
      const refundResult = await paylinkService.refundPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.secret,
        paylinkParams.initHash,
        paylinkParams.ciphertext,
        new TxHash(Fr.fromString(paylinkParams.txHash)),
        true, // grace period
        {
          sendOptions: {
            from: senderAccount.getAddress(),
            fee: { paymentMethod: refundPaymentMethod },
          },
          profile,
        },
      )
      await refundResult.txHash
      await refundResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-fpc",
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
  })

  // =============================================
  // benchmark_teardown flow (BenchmarkTeardownFeePaymentMethod)
  // =============================================

  describe("benchmark_teardown flow", () => {
    it("deposit -> claim (Google JWT) with benchmark_teardown FPC", async () => {
      const gasSettings = await getGasSettings()
      const maxFee = gasSettings.getFeeLimit().toBigInt()
      const senderPaymentMethod = new BenchmarkTeardownFeePaymentMethod(
        fpcAddress,
        gasSettings,
        maxFee,
      )
      const receiverPaymentMethod = new BenchmarkTeardownFeePaymentMethod(
        fpcAddress,
        gasSettings,
        maxFee,
      )

      const feeOptions = {
        sendOptions: {
          from: senderAccount.getAddress(),
          fee: { paymentMethod: senderPaymentMethod },
        },
        profile,
      }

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
          until_claimable: BigInt((await getChainTimestamp(node)) + 86400),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        feeOptions,
      )

      await waitForPaylinkDepositMined(node, paylinkParams)

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-teardown-fpc",
        functionName: "deposit (google)",
        txInspection: await inspectTransaction(
          new TxHash(Fr.fromString(paylinkParams.txHash)),
          node,
        ),
        ...profileStepsFor(paylinkService, profile),
      })

      // Verify not claimed
      const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.initHash,
        paylinkParams.secret,
      )
      expect(isClaimed).toBe(false)

      // Claim via L2 with benchmark_teardown FPC
      const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

      const receiverFeeOptions = {
        sendOptions: {
          from: recipientAccount.getAddress(),
          fee: { paymentMethod: receiverPaymentMethod },
        },
        profile,
      }

      const claimResult = await receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        toZkProofClaimInput(fixture),
        receiverFeeOptions,
      )
      await claimResult.txHash
      await claimResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-teardown-fpc",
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

    it("deposit -> refund pre-claim with benchmark_teardown FPC", async () => {
      const gasSettings = await getGasSettings()
      const maxFee = gasSettings.getFeeLimit().toBigInt()
      const senderPaymentMethod = new BenchmarkTeardownFeePaymentMethod(
        fpcAddress,
        gasSettings,
        maxFee,
      )

      const feeOptions = {
        sendOptions: {
          from: senderAccount.getAddress(),
          fee: { paymentMethod: senderPaymentMethod },
        },
        profile,
      }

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
          from_claimable: BigInt((await getChainTimestamp(node)) + 86400),
          until_claimable: BigInt((await getChainTimestamp(node)) + 86500),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        feeOptions,
      )

      await waitForPaylinkDepositMined(node, paylinkParams)

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-teardown-fpc",
        functionName: "deposit (refund_pre_claim)",
        txInspection: await inspectTransaction(
          new TxHash(Fr.fromString(paylinkParams.txHash)),
          node,
        ),
        ...profileStepsFor(paylinkService, profile),
      })

      const balanceBefore = await tokenService.getBalance(senderAccount)

      // Refund during grace period (gracePeriod = true -> refund_pre_claim)
      const refundPaymentMethod = new BenchmarkTeardownFeePaymentMethod(
        fpcAddress,
        gasSettings,
        maxFee,
      )
      const refundResult = await paylinkService.refundPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.secret,
        paylinkParams.initHash,
        paylinkParams.ciphertext,
        new TxHash(Fr.fromString(paylinkParams.txHash)),
        true, // grace period
        {
          sendOptions: {
            from: senderAccount.getAddress(),
            fee: { paymentMethod: refundPaymentMethod },
          },
          profile,
        },
      )
      await refundResult.txHash
      await refundResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-teardown-fpc",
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
  })

  // =============================================
  // sponsor_zk flow (ZKAppAttestFeePaymentMethod)
  // =============================================

  describe("sponsor_zk flow", () => {
    it("deposit -> claim (Google JWT) with sponsor_zk FPC", async () => {
      const gasSettings = await getGasSettings()
      const senderPaymentMethod = await buildZkPaymentMethod(
        fpcFixture,
        senderTpkMHash,
        txIndexRef,
        gasSettings,
      )
      const feeOptions = {
        sendOptions: {
          from: senderAccount.getAddress(),
          fee: { paymentMethod: senderPaymentMethod },
        },
        profile,
      }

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
          until_claimable: BigInt((await getChainTimestamp(node)) + 86400),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        feeOptions,
      )

      await waitForPaylinkDepositMined(node, paylinkParams)

      benchmarkResults.push({
        flowName: "paylink-email-sponsor-zk-fpc",
        functionName: "deposit (google)",
        txInspection: await inspectTransaction(
          new TxHash(Fr.fromString(paylinkParams.txHash)),
          node,
        ),
        ...profileStepsFor(paylinkService, profile),
      })

      // Verify not claimed
      const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.initHash,
        paylinkParams.secret,
      )
      expect(isClaimed).toBe(false)

      // Claim via L2 with sponsor_zk FPC (using receiver's tpkMHash)
      const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

      const receiverPaymentMethod = await buildZkPaymentMethod(
        fpcFixture,
        receiverTpkMHash,
        txIndexRef,
        gasSettings,
      )
      const receiverFeeOptions = {
        sendOptions: {
          from: recipientAccount.getAddress(),
          fee: { paymentMethod: receiverPaymentMethod },
        },
        profile,
      }

      const claimResult = await receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        toZkProofClaimInput(fixture),
        receiverFeeOptions,
      )
      await claimResult.txHash
      await claimResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-email-sponsor-zk-fpc",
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

    it("deposit -> refund pre-claim with sponsor_zk FPC", async () => {
      const gasSettings = await getGasSettings()
      const senderPaymentMethod = await buildZkPaymentMethod(
        fpcFixture,
        senderTpkMHash,
        txIndexRef,
        gasSettings,
      )
      const feeOptions = {
        sendOptions: {
          from: senderAccount.getAddress(),
          fee: { paymentMethod: senderPaymentMethod },
        },
        profile,
      }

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
          from_claimable: BigInt((await getChainTimestamp(node)) + 86400),
          until_claimable: BigInt((await getChainTimestamp(node)) + 86500),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        feeOptions,
      )

      await waitForPaylinkDepositMined(node, paylinkParams)

      benchmarkResults.push({
        flowName: "paylink-email-sponsor-zk-fpc",
        functionName: "deposit (refund_pre_claim)",
        txInspection: await inspectTransaction(
          new TxHash(Fr.fromString(paylinkParams.txHash)),
          node,
        ),
        ...profileStepsFor(paylinkService, profile),
      })

      const balanceBefore = await tokenService.getBalance(senderAccount)

      // Refund during grace period with sponsor_zk FPC
      const refundPaymentMethod = await buildZkPaymentMethod(
        fpcFixture,
        senderTpkMHash,
        txIndexRef,
        gasSettings,
      )
      const refundResult = await paylinkService.refundPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.secret,
        paylinkParams.initHash,
        paylinkParams.ciphertext,
        new TxHash(Fr.fromString(paylinkParams.txHash)),
        true, // grace period
        {
          sendOptions: {
            from: senderAccount.getAddress(),
            fee: { paymentMethod: refundPaymentMethod },
          },
          profile,
        },
      )
      await refundResult.txHash
      await refundResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-email-sponsor-zk-fpc",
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
  })
})
