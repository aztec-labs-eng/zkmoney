// Goal of this test is to use the bridge, get it to create the paylink contract, and then claim it with another transaction from l2?.

////////////////////////  Changes that needed to be made to the paylink contract ////////////////////////

// Disclaimer: this is single PXE currently

// For the flow from l1 - l2, the changes we made is having the paylink constructor call in the token-bridge contract,
// this allows for the user to make one transaction for it all to work

// For the paylink contract, we have the exit to L1 function in the claim function. This allows for a one transaction claim.
// The issue with this is that we need an authwit for this from the paylink contract, as the flow is
// Entrypoint -> Escrow -> Bridge -> Token (Burn)
// For this we needed to add  verify_private_authwit function to verify the authwit so we could create it and add it to the transaction for
// bridge to ask the token to burn the tokens.
// IDK if this is safe at all, if anyone with the keys can now generate authwits for the paylink contract.
// We also made the withdraw class for the relayer to send to the user!

/**
 * Bridge Relayer E2E Integration Test
 *
 * Tests the complete L1→L2 bridging flow:
 * 1. Deploy L1 contracts (BridgePolicy, ObsidionTokenPortal, TestERC20)
 * 2. Deploy L2 contracts (Token, ObsidionTokenBridge via BridgeService)
 * 3. Setup deposit EOA (EIP-7702 + init)
 * 4. Deposit tokens to EOA
 * 5. Sweep tokens to portal
 * 6. Wait for L1→L2 message
 * 7. Claim tokens on L2
 * 8. Verify L2 balance
 *
 * Prerequisites:
 * - Aztec sandbox running with Prague EVM: `aztec start --local-network`
 *   (This starts both Anvil with EIP-7702 support and Aztec sandbox)
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { computeSecretHash } from "@aztec/aztec.js/crypto"
import { poseidon2Hash } from "@zkpassport/poseidon2"

import {
  PaylinkService,
  EmailRegistryService,
  DEFAULT_CONTRACTS,
  PublicKeyRegistry,
  prepareJwtFromProvider,
  encodeJwtInput,
  computeNonce,
} from "@obsidion/sdk"
import {
  Contract,
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec/aztec.js/contracts"
import { deriveKeys } from "@aztec/aztec.js/keys"
import type { FieldLike } from "@aztec/aztec.js/abi"
import { mintTestTokens } from "@obsidion/l1-bridge"
import {
  createJwtPayload,
  setupJwtMocking,
  generateMultipleJwts,
} from "../../../aztec-contracts/test/utils/email.js"
import type { KeyPair } from "../../../aztec-contracts/test/utils/jwt.js"

import {
  setupBridgeTestInfra,
  createBurnAuthwit,
  type BridgeTestContext,
  DEPOSIT_AMOUNT,
  L1_CHAIN_ID,
  balanceOfAbi,
} from "./helpers/bridgeTestHarness.js"

describe("E2E: Bridge Relayer Full Flow", () => {
  let ctx: BridgeTestContext

  // Email-specific state
  let emailRegistryAddress: AztecAddress
  let paylinkAddress: AztecAddress
  let paylinkInstance: ContractInstanceWithAddress
  let paylinkSecret: Fr

  let emailRegistryService: EmailRegistryService
  let paylinkService: PaylinkService

  // JWT mocking - set up once in beforeAll so mock keys get registered in the email registry
  let restoreJwtFetch: (() => void) | undefined
  let jwtKeyPairs: KeyPair[]

  let args: {
    amount: bigint
    hash: FieldLike
    token: AztecAddress
    from_claimable: bigint
    until_claimable: bigint
    registry_address: AztecAddress
    sender_hash: FieldLike
  }

  // Test user
  const USER_SECRET_KEY = Fr.random()
  const DERIVATION_INDEX = 0
  let userRecipientAddress: AztecAddress

  afterAll(async () => {
    if (restoreJwtFetch) {
      restoreJwtFetch()
    }
  })

  beforeAll(async () => {
    ctx = await setupBridgeTestInfra()
    if (!ctx.infraAvailable) return

    // Create user recipient address (use admin for simplicity in test)
    userRecipientAddress = ctx.adminAccount.getAddress()

    // ── Email-specific setup ──────────────────────────────────────────────
    const GOOGLE_CLIENT_ID = "obsidion-wallet.apps.googleusercontent.com"
    const APPLE_AUD = "signin.obsidion.xyz"
    const BACKEND_URL = "http://localhost:5010/email"
    const networkID = poseidon2Hash([BigInt(await ctx.aztecNode.getBlockNumber())])
    emailRegistryService = new EmailRegistryService(
      ctx.obsidionWallet,
      ctx.adminAccount,
      BACKEND_URL,
      [GOOGLE_CLIENT_ID, APPLE_AUD],
      networkID.toString(),
    )

    // Set up JWT mocking BEFORE deploying the email registry so the mock JWK keys
    // are what get fetched and registered in the contract during deployEmailRegistryAndInitialize.
    const dummyPayload = createJwtPayload("test@obsidion.xyz", "0")
    const mockSetup = setupJwtMocking(dummyPayload)
    jwtKeyPairs = mockSetup.keyPairs
    restoreJwtFetch = mockSetup.restoreFetch

    // deploy the email registry service
    const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize({
      sendOptions: {
        from: ctx.adminAccount.getAddress(),
        fee: { paymentMethod: ctx.sponsoredFeePaymentMethod },
      },
    })
    emailRegistryAddress = emailRegistry.address
  }, 300_000) // 5 minute timeout for setup

  it("should compute correct constant secret hash", async () => {
    // This test computes the correct CONSTANT_SECRET_HASH using Aztec's Poseidon2
    // The result should be used in ObsidionTokenPortal.sol
    const secretHash = await computeSecretHash(Fr.ZERO)
    console.log(`\n*** Correct CONSTANT_SECRET_HASH (Poseidon2): ${secretHash.toString()} ***\n`)

    // Store for use in other tests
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

  it("should determine the paylink address ", async () => {
    paylinkService = new PaylinkService(
      ctx.obsidionWallet,
      ctx.adminAccount,
      ctx.tokenService,
      ctx.contractService,
      emailRegistryAddress,
    )

    //create the commitment
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, {
      email: "test@obsidion.xyz",
    })

    const senderPrehash = BigInt(ctx.funderWallet.account.address)

    args = {
      amount: DEPOSIT_AMOUNT,
      hash: commitment,
      token: ctx.l2TokenAddress,
      from_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400), // 10 min in future so grace-period refund window stays open
      until_claimable: BigInt(Math.floor(Date.now() / 1000) + 96400),
      registry_address: emailRegistryAddress,
      sender_hash: poseidon2Hash([senderPrehash]),
    }

    // manually compute the address as this will be a new artifact
    paylinkSecret = Fr.random()
    const artifact = await ctx.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )
    paylinkInstance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs: [
        args.amount,
        args.hash,
        args.token,
        args.registry_address,
        args.from_claimable,
        args.until_claimable,
        args.sender_hash,
      ],
      salt: new Fr(0n),
      publicKeys: (await deriveKeys(paylinkSecret)).publicKeys,
      deployer: ctx.l2BridgeAddress,
    })
    // not sure if the deployer is correct, its being deployed in the contract,
    // but is this going to derive it correctly?

    //register the contract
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
    console.log("STARTING E2E TEST: Full L1→L2 Bridge Flow")
    console.log("=".repeat(60))

    // ========================================
    // STEP 1: Setup deposit EOA
    // ========================================
    console.log("\n  STEP 1: Setup deposit EOA")

    const depositEOA = ctx.bridgeService.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)
    console.log(`   Deposit EOA: ${depositEOA}`)

    // Create and submit setup
    const signatures = await ctx.bridgeService.createSetupSignatures(
      USER_SECRET_KEY,
      paylinkAddress,
      DERIVATION_INDEX,
    )
    console.log(`   RecipientHash: ${signatures.recipientHash}`)

    // Only recipientHash goes on-chain (privacy-preserving)
    const setupResult = await ctx.bridgeService.setupDepositEOA(signatures)
    console.log(`   Setup TX: ${setupResult.txHash}`)

    // Verify EOA is initialized
    const isInitialized = await ctx.bridgeService.isEOAInitialized(depositEOA)
    expect(isInitialized).toBe(true)
    console.log("   EOA initialized with delegation and recipient hash")

    // ========================================
    // STEP 2: Deposit tokens to EOA
    // ========================================
    console.log("\n  STEP 2: Deposit tokens to EOA")

    // Mint tokens to funder
    const funderAddress = ctx.funderWallet.account!.address
    await mintTestTokens(
      ctx.funderWallet,
      ctx.publicClient,
      ctx.l1TokenAddress,
      funderAddress,
      DEPOSIT_AMOUNT,
    )
    console.log(`   Minted ${DEPOSIT_AMOUNT / 10n ** 18n} tokens to funder`)

    // Transfer to deposit EOA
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

    // ========================================
    // STEP 3: Check initial L2 balance
    // ========================================
    console.log("\n  STEP 3: Check initial L2 balance")

    const initialL2Balance = await ctx.l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    console.log(`   Initial L2 private balance: ${initialL2Balance}`)

    // ========================================
    // STEP 4: Execute full bridge flow (sweep + claim)
    // ========================================
    console.log("\n  STEP 4: Execute full bridge flow (sweep + claim)")

    // Process the deposit - this sweeps L1 and claims on L2 (private balance)
    const bridgeResult = await ctx.bridgeService.processDeposit(
      depositEOA,
      paylinkAddress,
      BigInt(DERIVATION_INDEX),
      true, // claim to private balance
      args.hash,
      args.from_claimable,
      args.until_claimable,
      args.registry_address,
      args.sender_hash,
      "l1SendToEmail",
      ctx.sponsoredFeePaymentMethod,
    )

    console.log(`   L1 Sweep TX: ${bridgeResult.sweep.txHash}`)
    console.log(`   L2 Claim TX: ${bridgeResult.claimReceipt.txHash.toString()}`)
    console.log(`   Amount bridged: ${bridgeResult.amount / 10n ** 18n} tokens`)

    // ========================================
    // STEP 5: Verify L2 balance
    // ========================================
    console.log("\n  STEP 5: Verify L2 balance")

    const finalL2Balance = await ctx.l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })

    const expectedBalance = initialL2Balance + DEPOSIT_AMOUNT
    expect(finalL2Balance).toBe(expectedBalance)
    console.log(`   Final L2 private balance: ${finalL2Balance / 10n ** 18n} tokens`)
    console.log("   L2 private balance increased by bridged amount")

    // Verify L1 EOA is empty
    const finalL1Balance = await ctx.bridgeService.getDepositBalance(depositEOA)
    expect(finalL1Balance).toBe(0n)
    console.log("   L1 deposit EOA is empty")

    console.log("\n" + "=".repeat(60))
    console.log("E2E TEST COMPLETE: Full L1→L2 Bridge Flow SUCCESS")
    console.log("=".repeat(60) + "\n")
  }, 300_000) // 5 minute timeout

  it("should refund the paylink back to l1 ! ", async () => {
    if (!ctx.infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    // get the l1 funder address balance
    const funderBalanceBefore = await ctx.publicClient.readContract({
      address: ctx.l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [ctx.funderWallet.account.address],
    })
    console.log(`   Funder balance: ${funderBalanceBefore / 10n ** 18n} tokens`)

    const l1SendToEmailArtifact = await ctx.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )
    const paylinkContract = Contract.at(paylinkAddress, l1SendToEmailArtifact, ctx.obsidionWallet)

    console.log("paylinkContract", paylinkContract.address)

    // Create authwit: L1SendToEmail authorizes bridge to burn_private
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

    // Simulate first to get a detailed error if something fails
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

    // Finalize L2→L1 withdrawal: the refund tx emitted an outbox message; the relayer
    // must call the L1 portal's withdraw() to release ERC20 to the funder.
    const blockNumber = tx.blockNumber!
    console.log("\n   Finalizing L2→L1 refund withdrawal...")
    await ctx.bridgeService.withdrawFromL1({
      blockNumber,
      amount: DEPOSIT_AMOUNT,
      recipient: ctx.funderWallet.account.address,
    })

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

  it.skip("should claim the paylink back to l1 ! ", async () => {
    if (!ctx.infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    // ── 1. JWT setup ──────────────────────────────────────────────────────────
    // Nonce is bound to the address of the claim caller (adminAccount = msg_sender in claim())
    const noncePreimage = Fr.random().toBigInt()
    const nonce = computeNonce(noncePreimage, ctx.adminAccount.getAddress().toBigInt())

    // Use the same keyPairs registered in the email registry during beforeAll.
    // generateMultipleJwts signs with the same key whose kid is already in the contract.
    const jwtPayload = createJwtPayload("test@obsidion.xyz", nonce)
    const [jwt] = generateMultipleJwts([jwtPayload], jwtKeyPairs)

    // Encode JWT into the struct the contract expects
    const publicKeyRegistry = new PublicKeyRegistry()
    const { input } = await prepareJwtFromProvider(jwt, noncePreimage, publicKeyRegistry, "google")
    const encodedJwt = encodeJwtInput(input)

    // ── 2. Reconstruct the L1SendToEmail contract instance ────────────────────
    const l1SendToEmailArtifact = await ctx.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )
    const paylinkContract = Contract.at(paylinkAddress, l1SendToEmailArtifact, ctx.obsidionWallet)

    console.log("paylinkContract", paylinkContract.address)

    // ── 3. Create authwit: L1SendToEmail authorizes bridge to burn_private ────
    const authwit = await createBurnAuthwit(ctx, paylinkAddress, paylinkSecret, DEPOSIT_AMOUNT)

    // ── 4. Call claim() ───────────────────────────────────────────────────────
    const l1RecipientEthAddress = EthAddress.fromString(ctx.funderWallet.account.address)

    const interaction = paylinkContract.methods.claim(
      encodedJwt,
      ctx.l2TokenAddress,
      emailRegistryAddress,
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

    // const profile = await interaction.profile({
    //   from: ctx.adminAccount.getAddress(),
    //   fee: { paymentMethod: ctx.sponsoredFeePaymentMethod },
    //   authWitnesses: [authwit],
    //   profileMode: "gates",
    //   skipProofGeneration: true,
    // })
    // console.log("profile", profile)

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
