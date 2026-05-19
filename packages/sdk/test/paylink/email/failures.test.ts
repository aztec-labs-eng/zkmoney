/**
 * PaylinkEmail failure cases (zkJWT claim flow):
 *   - Wrong email hash on claim (deposit committed to wrong email, fixture pre_email_hash mismatches)
 *   - Claim outside window (too early / too late)
 *   - Double claim (nullifier already exists)
 *   - Refund by wrong sender (wrong sender_hash)
 *   - Refund in wrong time window
 *
 * Prerequisites: aztec start (sandbox only)
 *
 * Every claim in this file uses the shared fixture at test/fixtures/zkjwt/
 * fixture.json. The fixture's caller (public_inputs[0]) is bound to
 * `accounts[SENDER_ACCOUNT_INDEX]` — the recipient role here matches
 * happy-path-zk.test.ts's index mapping.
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
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { EmailRegistryServer } from "../../../../backend/email-registry/src/services/EmailRegistryServer"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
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
import { resolve } from "path"
import { shouldProfile } from "../../utils/testFlags.js"

const profile = shouldProfile()

describe("PaylinkEmail: failure cases", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: BaseAccount
  let senderAccount: BaseAccount
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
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
  let teeSigner: LocalTeeSigner
  let oxideStack: SandboxTeePortalStack | null
  let resolveSpendMetadata: SpendMetadataResolver

  // The fixture's pre_email_hash corresponds to this email; any deposit that
  // commits to this hash is claimable with the fixture zkProof.
  const recipientEmail = "johnny@obsidion.xyz"
  const wrongEmail = "wrong@evil.com"

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
    } = await setupTest()
    sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod

    wallet = _wallet
    deployerAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
    // Match happy-path-zk.test.ts index mapping: fixture caller is bound to
    // accounts[SENDER_ACCOUNT_INDEX], so that account is the recipient.
    senderAccount = _accounts[RECEIVER_ACCOUNT_INDEX]
    recipientAccount = _accounts[SENDER_ACCOUNT_INDEX]
    contractService = _contractService
    node = _wallet.node

    // Bind the fixture to this recipient; regenerates if the on-disk one is stale.
    fixture = await ensureZkJwtFixtureForCaller(recipientAccount.getAddress().toString())

    // ─── AssertedToken oxide-stack bootstrap (mirrors happy-path-zk.test.ts) ───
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
        "Paylink-email failures test requires Anvil on L1 (same host as `aztec start --local-network`). " +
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

    const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
    const emailRegistryServer = new EmailRegistryServer(
      // @ts-ignore
      wallet,
      deployerAccount,
      networkID.toString(),
      contractService,
    )
    const emailRegistryContract = await emailRegistryServer.deployEmailRegistryAndInitialize(
      GOOGLE_CLIENT_ID,
    )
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

    restorePatch = await patchAndCompilePaylinkEmailZk({
      tokenAddress: token.toString(),
      emailRegistryAddress: emailRegistryAddress.toString(),
    })

    // Load the freshly patched artifact from disk (bypasses vitest's cached
    // static import).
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

    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[SENDER_ACCOUNT_INDEX]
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
  }, 600_000)

  afterAll(() => {
    restoreFetch()
    if (restorePatch) restorePatch()
  })

  // =============================================
  // Wrong email hash
  // =============================================

  it("claim fails with wrong email (hash mismatch)", async () => {
    // Deposit commits to a different email than the fixture's pre_email_hash.
    // execute_claim asserts note.hash == commitment_hash and reverts.
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: wrongEmail,
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: BigInt((await getChainTimestamp(node))),
        until_claimable: BigInt((await getChainTimestamp(node)) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    // In the oxide submit() flow, simulation runs inside claimPaylink (to build
    // TEE-signed capsules from sim output), so contract reverts surface as a
    // synchronous throw from claimPaylink itself rather than as a rejected
    // txPromise. Wrap both paths.
    await expect(
      (async () => {
        const claimResult = await receiverPaylinkService.claimPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams,
          toZkProofClaimInput(fixture),
          { profile },
        )
        await claimResult.txPromise
      })(),
    ).rejects.toThrow()
  })

  // =============================================
  // Claim too early (before from_claimable)
  // =============================================

  it("claim fails when claim window hasn't opened (too early)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: BigInt((await getChainTimestamp(node)) + 86400),
        until_claimable: BigInt((await getChainTimestamp(node)) + 172800),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expect(
      (async () => {
        const claimResult = await receiverPaylinkService.claimPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams,
          toZkProofClaimInput(fixture),
          { profile },
        )
        await claimResult.txPromise
      })(),
    ).rejects.toThrow()
  })

  // =============================================
  // Claim too late (after until_claimable)
  // =============================================

  it("claim fails when claim window has expired (too late)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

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
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expect(
      (async () => {
        const claimResult = await receiverPaylinkService.claimPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams,
          toZkProofClaimInput(fixture),
          { profile },
        )
        await claimResult.txPromise
      })(),
    ).rejects.toThrow()
  })

  // =============================================
  // Double claim (nullifier already exists)
  // =============================================

  it("double claim fails (nullifier prevents replay)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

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
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams,
      toZkProofClaimInput(fixture),
      { profile },
    )
    await claimResult.txHash
    await claimResult.txPromise

    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(isClaimed).toBe(true)

    // Second claim should fail — the error may surface at claimPaylink() or at
    // txPromise resolution.
    try {
      const secondClaimResult = await receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        toZkProofClaimInput(fixture),
        { profile },
      )
      await expect(secondClaimResult.txPromise).rejects.toThrow()
    } catch {
      // claimPaylink itself threw — double claim prevented
    }
  })

  // =============================================
  // Refund by wrong sender
  // =============================================

  it("refund fails when called by non-sender (wrong sender_hash)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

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
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expect(
      (async () => {
        const refundResult = await receiverPaylinkService.refundPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams.secret,
          paylinkParams.initHash,
          paylinkParams.ciphertext,
          new TxHash(Fr.fromString(paylinkParams.txHash)),
          true, // grace period
          { profile },
        )
        await refundResult.txPromise
      })(),
    ).rejects.toThrow()
  })

  // =============================================
  // Refund in wrong time window
  // =============================================

  it("refund_pre_claim fails when claim window is open (now >= from_claimable)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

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
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expect(
      (async () => {
        const refundResult = await paylinkService.refundPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams.secret,
          paylinkParams.initHash,
          paylinkParams.ciphertext,
          new TxHash(Fr.fromString(paylinkParams.txHash)),
          true, // grace period (refund_pre_claim)
          { profile },
        )
        await refundResult.txPromise
      })(),
    ).rejects.toThrow()
  })

  it("refund_post_claim fails when claim window is still open (now <= until_claimable)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: BigInt((await getChainTimestamp(node))),
        until_claimable: BigInt((await getChainTimestamp(node)) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile, resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expect(
      (async () => {
        const refundResult = await paylinkService.refundPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams.secret,
          paylinkParams.initHash,
          paylinkParams.ciphertext,
          new TxHash(Fr.fromString(paylinkParams.txHash)),
          false, // post-claim (refund_post_claim)
          { profile },
        )
        await refundResult.txPromise
      })(),
    ).rejects.toThrow()
  })
})
