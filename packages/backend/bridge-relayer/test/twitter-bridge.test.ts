/**
 * Twitter Paylink Bridge E2E Integration Test
 *
 * Tests the complete L1→L2 bridging flow for Twitter (zkTLS) paylinks.
 * Uses the shared bridge test harness for common infrastructure setup.
 *
 * Prerequisites:
 * - Aztec sandbox running with Prague EVM: `aztec start --local-network`
 */

// TODO: deprecated until procos updates to the paylink

import { describe, it, expect, beforeAll } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { computeSecretHash } from "@aztec/aztec.js/crypto"
import { poseidon2Hash } from "@zkpassport/poseidon2"

import { PaylinkService, DEFAULT_CONTRACTS } from "@obsidion/sdk"
import {
  Contract,
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec/aztec.js/contracts"
import { deriveKeys } from "@aztec/aztec.js/keys"
import type { FieldLike } from "@aztec/aztec.js/abi"
import { mintTestTokens } from "@obsidion/l1-bridge"
import {
  type AttestationFile,
  parseHashingData,
} from "../../../aztec-contracts/src/twitter/att_verifier_parsing/src/index.js"
import { attestation2 } from "../../../aztec-contracts/test/payToEmail/twitterTLSFixture.js"

import {
  setupBridgeTestInfra,
  createBurnAuthwit,
  type BridgeTestContext,
  DEPOSIT_AMOUNT,
  L1_CHAIN_ID,
  balanceOfAbi,
} from "./helpers/bridgeTestHarness.js"

describe("E2E: Twitter Paylink Bridge Flow", () => {
  let ctx: BridgeTestContext

  // Twitter-specific state
  let paylinkService: PaylinkService
  let paylinkAddress: AztecAddress
  let paylinkInstance: ContractInstanceWithAddress
  let paylinkSecret: Fr

  let args: {
    amount: bigint
    hash: FieldLike
    token: AztecAddress
    from_claimable: bigint
    until_claimable: bigint
    sender_hash: FieldLike
  }

  // Test user
  const USER_SECRET_KEY = Fr.random()
  const DERIVATION_INDEX = 0

  beforeAll(async () => {
    ctx = await setupBridgeTestInfra()
    if (!ctx.infraAvailable) return

    // Twitter needs no email registry, no JWT mocking
    paylinkService = new PaylinkService(
      ctx.obsidionWallet,
      ctx.adminAccount,
      ctx.tokenService,
      ctx.contractService,
    )
  }, 300_000)

  it("should compute correct constant secret hash", async () => {
    const secretHash = await computeSecretHash(Fr.ZERO)
    console.log(`\n*** Correct CONSTANT_SECRET_HASH (Poseidon2): ${secretHash.toString()} ***\n`)
    expect(secretHash.toString()).toMatch(/^0x[a-fA-F0-9]+$/)
  })

  it("should derive deterministic deposit address", async () => {
    if (!ctx.infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    const address1 = ctx.bridgeService.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)
    const address2 = ctx.bridgeService.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)

    expect(address1).toBe(address2)
    expect(address1).toMatch(/^0x[a-fA-F0-9]{40}$/)
    console.log(`Deposit address: ${address1}`)
  })

  it("should determine the paylink address", async () => {
    if (!ctx.infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    // Compute Twitter commitment (SHA-256 of quoted username)
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, {
      username: "niallinio",
    })

    const senderPrehash = BigInt(ctx.funderWallet.account.address)

    args = {
      amount: DEPOSIT_AMOUNT,
      hash: commitment,
      token: ctx.l2TokenAddress,
      from_claimable: BigInt(Math.floor(Date.now() / 1000) + 600),
      until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      sender_hash: poseidon2Hash([senderPrehash]),
    }

    paylinkSecret = Fr.random()
    const artifact = await ctx.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1TwitterTLS,
    )

    // L1TwitterTLS constructor: (amount, user_hash, token, from_claimable, until_claimable, sender_hash)
    paylinkInstance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs: [
        args.amount,
        args.hash,
        args.token,
        args.from_claimable,
        args.until_claimable,
        args.sender_hash,
      ],
      salt: new Fr(0n),
      publicKeys: (await deriveKeys(paylinkSecret)).publicKeys,
      deployer: ctx.l2BridgeAddress,
    })

    await ctx.obsidionWallet.registerContract(paylinkInstance, artifact, paylinkSecret)

    console.log(`   Paylink address: ${paylinkInstance.address}`)
    paylinkAddress = paylinkInstance.address
  })

  it("should complete full L1→L2 bridge flow", async () => {
    if (!ctx.infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    console.log("\n" + "=".repeat(60))
    console.log("STARTING E2E TEST: Full L1→L2 Twitter Bridge Flow")
    console.log("=".repeat(60))

    // STEP 1: Setup deposit EOA
    console.log("\n  STEP 1: Setup deposit EOA")

    const depositEOA = ctx.bridgeService.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)
    console.log(`   Deposit EOA: ${depositEOA}`)

    const signatures = await ctx.bridgeService.createSetupSignatures(
      USER_SECRET_KEY,
      paylinkAddress,
      DERIVATION_INDEX,
    )
    console.log(`   RecipientHash: ${signatures.recipientHash}`)

    const setupResult = await ctx.bridgeService.setupDepositEOA(signatures)
    console.log(`   Setup TX: ${setupResult.txHash}`)

    const isInitialized = await ctx.bridgeService.isEOAInitialized(depositEOA)
    expect(isInitialized).toBe(true)
    console.log("   EOA initialized with delegation and recipient hash")

    // STEP 2: Deposit tokens to EOA
    console.log("\n  STEP 2: Deposit tokens to EOA")

    const funderAddress = ctx.funderWallet.account!.address
    await mintTestTokens(
      ctx.funderWallet,
      ctx.publicClient,
      ctx.l1TokenAddress,
      funderAddress,
      DEPOSIT_AMOUNT,
    )
    console.log(`   Minted ${DEPOSIT_AMOUNT / 10n ** 18n} tokens to funder`)

    const transferHash = await ctx.funderWallet.writeContract({
      address: ctx.l1TokenAddress,
      abi: [
        {
          name: "transfer",
          type: "function",
          inputs: [
            { name: "to", type: "address" },
            { name: "amount", type: "uint256" },
          ],
          outputs: [{ name: "", type: "bool" }],
          stateMutability: "nonpayable",
        },
      ] as const,
      functionName: "transfer",
      args: [depositEOA, DEPOSIT_AMOUNT],
    })
    await ctx.publicClient.waitForTransactionReceipt({ hash: transferHash })

    const balance = await ctx.bridgeService.getDepositBalance(depositEOA)
    expect(balance).toBe(DEPOSIT_AMOUNT)
    console.log(`   Deposit EOA balance: ${balance / 10n ** 18n} tokens`)

    // STEP 3: Check initial L2 balance
    console.log("\n  STEP 3: Check initial L2 balance")

    const initialL2Balance = await ctx.l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    console.log(`   Initial L2 private balance: ${initialL2Balance}`)

    // STEP 4: Execute full bridge flow (sweep + claim)
    console.log("\n  STEP 4: Execute full bridge flow (sweep + claim)")

    const bridgeResult = await ctx.bridgeService.processDeposit(
      depositEOA,
      paylinkAddress,
      BigInt(DERIVATION_INDEX),
      true,
      args.hash,
      args.from_claimable,
      args.until_claimable,
      AztecAddress.ZERO, // no registry for Twitter
      args.sender_hash,
      "l1TwitterTLS",
      ctx.sponsoredFeePaymentMethod,
    )

    console.log(`   L1 Sweep TX: ${bridgeResult.sweep.txHash}`)
    console.log(`   L2 Claim TX: ${bridgeResult.claimReceipt.txHash.toString()}`)
    console.log(`   Amount bridged: ${bridgeResult.amount / 10n ** 18n} tokens`)

    // STEP 5: Verify L2 balance
    console.log("\n  STEP 5: Verify L2 balance")

    const finalL2Balance = await ctx.l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })

    const expectedBalance = initialL2Balance + DEPOSIT_AMOUNT
    expect(finalL2Balance).toBe(expectedBalance)
    console.log(`   Final L2 private balance: ${finalL2Balance / 10n ** 18n} tokens`)
    console.log("   L2 private balance increased by bridged amount")

    const finalL1Balance = await ctx.bridgeService.getDepositBalance(depositEOA)
    expect(finalL1Balance).toBe(0n)
    console.log("   L1 deposit EOA is empty")

    console.log("\n" + "=".repeat(60))
    console.log("E2E TEST COMPLETE: Full L1→L2 Twitter Bridge Flow SUCCESS")
    console.log("=".repeat(60) + "\n")
  }, 300_000)

  it.skip("should refund the paylink back to l1", async () => {
    if (!ctx.infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    const funderBalanceBefore = await ctx.publicClient.readContract({
      address: ctx.l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [ctx.funderWallet.account.address],
    })
    console.log(`   Funder balance: ${funderBalanceBefore / 10n ** 18n} tokens`)

    const l1TwitterTLSArtifact = await ctx.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1TwitterTLS,
    )
    const paylinkContract = Contract.at(paylinkAddress, l1TwitterTLSArtifact, ctx.obsidionWallet)

    console.log("paylinkContract", paylinkContract.address)

    // Create authwit: L1TwitterTLS authorizes bridge to burn_private
    const authwit = await createBurnAuthwit(ctx, paylinkAddress, paylinkSecret, DEPOSIT_AMOUNT)

    // Call refund_grace_period
    const l1RecipientEthAddress = EthAddress.fromString(ctx.funderWallet.account.address)

    const interaction = paylinkContract.methods.refund_grace_period(
      ctx.l2TokenAddress,
      ctx.l2BridgeAddress,
      new Fr(L1_CHAIN_ID),
      l1RecipientEthAddress,
      EthAddress.fromString(ctx.portalAddress),
    )

    const sim = await interaction.simulate({
      from: ctx.adminAccount.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: ctx.sponsoredFeePaymentMethod },
    })
    console.log("sim", sim)

    const tx = await interaction.send({
      from: ctx.adminAccount.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: ctx.sponsoredFeePaymentMethod },
    })
    console.log("tx", tx)

    expect(tx.status).toBe("checkpointed")
    console.log(`   Refund TX: ${tx.txHash.toString()}`)

    const finalL2Balance = await ctx.l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    expect(finalL2Balance).toBe(0n)

    const finalL1Balance = await ctx.publicClient.readContract({
      address: ctx.l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [ctx.funderWallet.account.address],
    })
    console.log(`   Final L1 funder balance: ${finalL1Balance / 10n ** 18n} tokens`)
    expect(finalL1Balance).toBe(funderBalanceBefore + DEPOSIT_AMOUNT)
    console.log("   L1 funder balance increased by bridged amount")
  })

  it("should claim the paylink", async () => {
    // NOTE: This test is mutually exclusive with "should refund the paylink back to l1".
    // To run this test, skip the refund test above (the refund spends the paylink balance).
    if (!ctx.infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    // ── 1. Parse zkTLS attestation ────────────────────────────────────────────
    const attestationFile: AttestationFile = JSON.parse(JSON.stringify(attestation2))
    const attestationData = parseHashingData(attestationFile, {
      maxResponseNum: 1,
      allowedUrls: ["https://api.x.com"],
    })

    // ── 2. Reconstruct the L1TwitterTLS contract instance ─────────────────────
    const l1TwitterTLSArtifact = await ctx.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1TwitterTLS,
    )
    const paylinkContract = Contract.at(paylinkAddress, l1TwitterTLSArtifact, ctx.obsidionWallet)

    console.log("paylinkContract", paylinkContract.address)

    // ── 3. Create authwit: L1TwitterTLS authorizes bridge to burn_private ─────
    const authwit = await createBurnAuthwit(ctx, paylinkAddress, paylinkSecret, DEPOSIT_AMOUNT)

    // ── 4. Call claim() ───────────────────────────────────────────────────────
    const l1RecipientEthAddress = EthAddress.fromString(ctx.funderWallet.account.address)

    const interaction = paylinkContract.methods.claim(
      attestationData.publicKeyX,
      attestationData.publicKeyY,
      attestationData.hash,
      attestationData.signature,
      attestationData.requestUrls[0],
      attestationData.allowedUrls[0],
      attestationData.dataHashes[0],
      attestationData.plainJsonResponses[0],
      attestationData.id,
      ctx.l2TokenAddress,
      ctx.l2BridgeAddress,
      new Fr(L1_CHAIN_ID),
      l1RecipientEthAddress,
      EthAddress.fromString(ctx.portalAddress),
    )

    const sim = await interaction.simulate({
      from: ctx.adminAccount.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: ctx.sponsoredFeePaymentMethod },
    })
    console.log("sim", sim)

    const tx = await interaction.send({
      from: ctx.adminAccount.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: ctx.sponsoredFeePaymentMethod },
    })

    expect(tx.status).toBe("checkpointed")
    console.log(`   Claim TX: ${tx.txHash.toString()}`)

    // ── 5. Verify L2 balance of paylink contract is 0 ─────────────────────────
    const finalL2Balance = await ctx.l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    expect(finalL2Balance).toBe(0n)
    console.log("   L2 paylink balance is now 0")

    // ── 6. Finalize: withdraw from L1 portal ──────────────────────────────────
    // The claim() tx created an L2→L1 message. Now the relayer submits the
    // outbox proof to ObsidionTokenPortal.withdraw() to release ERC20 to recipient.
    console.log("\n  STEP 6: Finalize L2→L1 withdrawal")

    const blockNumber = tx.blockNumber!

    const initialL1Balance = await ctx.publicClient.readContract({
      address: ctx.l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [ctx.funderWallet.account.address],
    })
    console.log(`   Initial L1 recipient balance: ${initialL1Balance / 10n ** 18n} tokens`)

    const l1TxHash = await ctx.bridgeService.withdrawFromL1({
      blockNumber,
      amount: DEPOSIT_AMOUNT,
      recipient: ctx.funderWallet.account.address,
    })
    console.log(`   L1 Withdrawal TX: ${l1TxHash}`)

    const finalL1Balance = await ctx.publicClient.readContract({
      address: ctx.l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [ctx.funderWallet.account.address],
    })
    expect(finalL1Balance).toBe(initialL1Balance + DEPOSIT_AMOUNT)
    console.log(`   L1 recipient received ${DEPOSIT_AMOUNT / 10n ** 18n} tokens`)
  })
})
