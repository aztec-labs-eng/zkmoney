/**
 * PaylinkZKPName FPC benchmark: measures deposit, claim, and refund costs
 * when using the real ObsidionFPC contract via the sponsor_zk entrypoint
 * (ZK cert chain proof + Schnorr signature).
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
  setupObsidionFPC,
  registerObsidionFPCOnPXE,
  computeTpkMHash,
  buildZkPaymentMethod,
  getChainDateInt,
  ObsidionFPCFixture,
  waitForPaylinkDepositMined,
} from "../../utils"
import { shouldProfile } from "../../utils/testFlags.js"
import { patchAndCompilePaylink } from "../../utils/patchPaylink"
import { inspectTransaction } from "../../utils/txInspector.js"
import {
  writeBenchmarkReport,
  BenchmarkEntry,
  profileStepsFor,
} from "../../utils/benchmarkReporter.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  sendEmptyTxs,
  TokenService,
} from "../../../src"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { parseUnits } from "viem"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { LocalTeeSigner } from "@oxide/tee/signer.js"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import {
  initializePortalAndRegisterTeeForAssertedToken,
  l1DepositAndClaimPrivateBalance,
  tryDeploySandboxTeePortalStack,
  type SandboxTeePortalStack,
} from "../../utils/assertedTokenOxideSandbox"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { bundleNameProofFromFixture } from "../../fixtures/zkPassport/zkPassportFixtures"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { GasSettings } from "@aztec/stdlib/gas"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"

const profile = shouldProfile()

describe("PaylinkZKPName: FPC benchmark (ObsidionFPC)", () => {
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
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let teeSigner: LocalTeeSigner
  let oxideStack: SandboxTeePortalStack | null
  let resolveSpendMetadata: SpendMetadataResolver

  // ObsidionFPC fixture (populated in beforeAll)
  let fpcFixture: ObsidionFPCFixture
  let fpcAddress: AztecAddress

  // tpkMHash per account (sender + receiver)
  let senderTpkMHash: Fr
  let receiverTpkMHash: Fr

  // Incrementing txIndex counter to avoid nullifier collisions
  const txIndexRef = { value: 0 }

  beforeAll(async () => {
    // ── 1. Standard sandbox setup ──
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _fpm,
    } = await setupTest()

    wallet = _wallet
    // all the same accounts, not ideal, but need to as the proof is bound to them
    deployerAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
    senderAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
    recipientAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
    contractService = _contractService
    node = _wallet.node
    sponsoredFeePaymentMethod = _fpm

    // ── 2. Deploy + fund ObsidionFPC ──
    fpcFixture = await setupObsidionFPC(wallet, deployerAccount, sponsoredFeePaymentMethod)
    fpcAddress = fpcFixture.fpcAddress

    // Compute tpkMHash for sender
    const accountsData = await getInitialTestAccountsData()
    senderTpkMHash = await computeTpkMHash(accountsData[SENDER_ACCOUNT_INDEX].secret)

    // ── 3. AssertedToken oxide-stack bootstrap (replaces legacy bridge + dripToken) ──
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
        "Paylink-zkpName FPC benchmark requires Anvil on L1 (same host as `aztec start --local-network`).",
      )
    }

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

    const bridgeArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
    await initializePortalAndRegisterTeeForAssertedToken({
      teeSigner,
      oxideStack,
      l2BridgeAddress: tokenContract.address,
      wallet,
      relayerAccount: senderAccount,
      feePaymentMethod: sponsoredFeePaymentMethod,
      bridgeArtifact,
    })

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

    // Patch TOKEN_ADDRESS and compile PaylinkZKPName
    restorePatch = await patchAndCompilePaylink("paylink_zkp_name", {
      tokenAddress: token.toString(),
    })

    // Load fresh artifact
    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_zkp_name/paylink_zkp_name-PaylinkZKPName.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkZKPName, freshArtifact)

    await wallet.setAccounts([senderAccount])

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      undefined,
    )

    // ── 4. Setup receiver PXE ──
    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet

    // Compute tpkMHash for receiver
    receiverTpkMHash = await computeTpkMHash(accountsData[RECEIVER_ACCOUNT_INDEX].secret)

    receiverTokenService = await TokenService.create(
      receiverWallet,
      recipientAccount,
      "USDC",
      undefined,
      teeSigner,
    )

    // Register ObsidionFPC on receiver PXE
    await registerObsidionFPCOnPXE(receiverWallet, fpcFixture)

    // Register token on receiver PXE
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
    )
  }, 600_000)

  afterAll(() => {
    if (restorePatch) restorePatch()
    if (benchmarkResults.length > 0) {
      writeBenchmarkReport(benchmarkResults, "paylink-zkp-name-fpc-benchmark")
    }
  })

  // =============================================
  // Helper: build gas settings from node
  // =============================================

  async function getGasSettings(): Promise<GasSettings> {
    const minFees = await node.getCurrentMinFees()
    return GasSettings.fallback({ maxFeesPerGas: minFees })
  }

  // TODO: sponsor_zk flow is skipped — the cert-chain proof's tpk_m_hash is
  // bound to accountsData[0] (deployer) by generate-cert-chain-fixtures.mjs, but
  // these subtests pay fees from sender/receiver accounts whose tpkMs differ, so
  // the on-chain `tpk_m_hash == poseidon2(msg_sender.tpk_m, 2)` check fails. Enable
  // by either routing the deposit/claim through the deployer (matches sponsorZk.
  // integration.test) or regenerating the cert-chain proof per caller.

  describe.skip("sponsor_zk flow", () => {
    it("deposit -> claim (zkPassport name) with sponsor_zk FPC", async () => {
      const gasSettings = await getGasSettings()
      const senderPaymentMethod = await buildZkPaymentMethod(
        fpcFixture,
        gasSettings,
        await getChainDateInt(node),
        txIndexRef.value++,
      )
      const feeOptions = {
        sendOptions: {
          from: senderAccount.getAddress(),
          fee: { paymentMethod: senderPaymentMethod },
        },
        profile,
        resolveSpendMetadata,
      }

      const commitment = await paylinkService.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkZKPName,
        { firstName: "John", lastName: "Smith" },
      )

      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n,
          hash: commitment,
          token: token,
          from_claimable: 0n,
          until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
        },
        DEFAULT_CONTRACTS.paylinkZKPName,
        feeOptions,
      )

      await waitForPaylinkDepositMined(node, paylinkParams)

      benchmarkResults.push({
        flowName: "paylink-zkp-name-sponsor-zk-fpc",
        functionName: "deposit",
        txInspection: await inspectTransaction(
          new TxHash(Fr.fromString(paylinkParams.txHash)),
          node,
        ),
        ...profileStepsFor(paylinkService, profile),
      })

      const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
        DEFAULT_CONTRACTS.paylinkZKPName,
        paylinkParams.initHash,
        paylinkParams.secret,
      )
      expect(isClaimed).toBe(false)

      const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

      const receiverPaymentMethod = await buildZkPaymentMethod(
        fpcFixture,
        gasSettings,
        await getChainDateInt(node),
        txIndexRef.value++,
      )
      const receiverFeeOptions = {
        sendOptions: {
          from: recipientAccount.getAddress(),
          fee: { paymentMethod: receiverPaymentMethod },
        },
        profile,
      }

      const { proof } = await bundleNameProofFromFixture()
      const claimResult = await receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkZKPName,
        paylinkParams,
        proof,
        receiverFeeOptions,
      )
      await claimResult.txHash
      await claimResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-zkp-name-sponsor-zk-fpc",
        functionName: "claim (zkPassport)",
        txInspection: await inspectTransaction(
          new TxHash(Fr.fromString((await claimResult.txPromise).txHash)),
          node,
        ),
        ...profileStepsFor(receiverPaylinkService, profile),
      })

      const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
      expect(balanceAfter).toBeGreaterThan(balanceBefore)

      await sendEmptyTxs(wallet, senderAccount, 1)

      const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(
        DEFAULT_CONTRACTS.paylinkZKPName,
        paylinkParams.initHash,
        paylinkParams.secret,
      )
      expect(isClaimedAfter).toBe(true)
    })

    it("deposit -> refund pre-claim with sponsor_zk FPC", async () => {
      const gasSettings = await getGasSettings()
      const senderPaymentMethod = await buildZkPaymentMethod(
        fpcFixture,
        gasSettings,
        await getChainDateInt(node),
        txIndexRef.value++,
      )
      const feeOptions = {
        sendOptions: {
          from: senderAccount.getAddress(),
          fee: { paymentMethod: senderPaymentMethod },
        },
        profile,
        resolveSpendMetadata,
      }

      const commitment = await paylinkService.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkZKPName,
        { firstName: "John", lastName: "Smith" },
      )

      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n,
          hash: commitment,
          token: token,
          from_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
          until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86500),
        },
        DEFAULT_CONTRACTS.paylinkZKPName,
        feeOptions,
      )

      await waitForPaylinkDepositMined(node, paylinkParams)

      benchmarkResults.push({
        flowName: "paylink-zkp-name-sponsor-zk-fpc",
        functionName: "deposit (refund_pre_claim)",
        txInspection: await inspectTransaction(
          new TxHash(Fr.fromString(paylinkParams.txHash)),
          node,
        ),
        ...profileStepsFor(paylinkService, profile),
      })

      const balanceBefore = await tokenService.getBalance(senderAccount)

      const refundPaymentMethod = await buildZkPaymentMethod(
        fpcFixture,
        gasSettings,
        await getChainDateInt(node),
        txIndexRef.value++,
      )
      const refundResult = await paylinkService.refundPaylink(
        DEFAULT_CONTRACTS.paylinkZKPName,
        paylinkParams.secret,
        paylinkParams.initHash,
        paylinkParams.ciphertext,
        new TxHash(Fr.fromString(paylinkParams.txHash)),
        true,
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
        flowName: "paylink-zkp-name-sponsor-zk-fpc",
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
